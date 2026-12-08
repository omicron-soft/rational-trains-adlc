#!/usr/bin/env bash
#   bash quality/telemetry/deploy.sh --project <project> --region <region> [--front mapping|worker] [--build-account <email>]
# Deploys the receiver rt-telemetry, after making rt_telemetry and its tables or updating their schemas in place; prints, never runs, its grants and its front; exit 1 when the service is left closed.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
rt=$(cd "$here/../.." && pwd)
usage() {
  echo "usage: bash quality/telemetry/deploy.sh --project <project> --region <region> [--front mapping|worker] [--build-account <email>]" >&2
  exit 2
}

project= region= front=mapping builder=
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || usage
  case "$1" in
    --project) project=$2 ;;
    --region) region=$2 ;;
    --front) front=$2 ;;
    --build-account) builder=$2 ;;
    *) usage ;;
  esac
  shift 2
done
[[ $project =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]] || usage
[[ $region =~ ^[a-z]+-[a-z]+[0-9]+$ ]] || usage
[[ -z $builder || $builder =~ ^[a-z0-9-]+@[a-z0-9.-]+\.iam\.gserviceaccount\.com$ ]] || usage
case "$front" in mapping|worker) ;; *) usage ;; esac

SERVICE=rt-telemetry
DATASET=rt_telemetry
DOMAIN=telemetry.rational.delivery
ACCOUNT=$SERVICE@$project.iam.gserviceaccount.com

paths=(lib quality train VERSION settings.defaults.conf)
if [ -n "$(git -C "$rt" status --porcelain -- "${paths[@]}")" ]; then
  echo "!! ${paths[*]}: uncommitted changes there: commit them first, the service is labelled with its commit" >&2
  exit 1
fi
commit=$(git -C "$rt" rev-parse --short HEAD)

# The receiver's query asks for the EU location, so its dataset is there.
if ! bq --project_id="$project" show --format=none "$project:$DATASET" >/dev/null 2>&1; then
  bq --project_id="$project" --location=EU mk --quiet --dataset --description "Anonymous telemetry, taken in by $SERVICE" "$project:$DATASET" >/dev/null
  echo "== dataset $project:$DATASET made, in the EU"
fi
# The tables before the receiver that writes them; bq update appends a new column: #562
for table in telemetry_installs telemetry_cars; do
  if bq --project_id="$project" show --format=none "$project:$DATASET.$table" >/dev/null 2>&1; then
    bq --project_id="$project" update --quiet --schema "$here/tables/$table.json" "$project:$DATASET.$table" >/dev/null
    echo "== table $table is there, its schema updated in place"
  else
    bq --project_id="$project" mk --quiet --table "$project:$DATASET.$table" "$here/tables/$table.json" >/dev/null
    echo "== table $table made"
  fi
done

if ! gcloud iam service-accounts describe "$ACCOUNT" --project "$project" >/dev/null 2>&1; then
  gcloud iam service-accounts create "$SERVICE" --project "$project" --display-name "The telemetry receiver" --quiet
fi

ctx=$(mktemp -d)
trap 'rm -rf "$ctx"' EXIT
cp -R "$rt/lib" "$rt/quality" "$rt/train" "$ctx/"
# lib/result-file.mjs refuses an owner's message in a secret's shape by the reviewer's own shapes (#1939).
mkdir -p "$ctx/cloud-reviewer/lib"
cp "$rt/cloud-reviewer/lib/scrub.mjs" "$ctx/cloud-reviewer/lib/"
cp "$rt/VERSION" "$rt/settings.defaults.conf" "$here/Dockerfile" "$ctx/"
build=()
[ -z "$builder" ] || build=(--build-service-account "projects/$project/serviceAccounts/$builder")
gcloud run deploy "$SERVICE" --source "$ctx" --project "$project" --region "$region" \
  --service-account "$ACCOUNT" --max-instances 1 --allow-unauthenticated --timeout 30 --port 8080 \
  --labels "rt-commit=$commit" --set-env-vars "RT_GCP_PROJECT=$project" "--args=--front=$front" \
  ${build[@]+"${build[@]}"} --quiet
at=(--project "$project" --region "$region")
url=$(gcloud run services describe "$SERVICE" "${at[@]}" --format 'value(status.url)')
# --allow-unauthenticated that fails only warns: a closed service answers every request 403.
iam_off=$(gcloud run services describe "$SERVICE" "${at[@]}" --format 'value(metadata.annotations."run.googleapis.com/invoker-iam-disabled")')
public=$(gcloud run services get-iam-policy "$SERVICE" "${at[@]}" --flatten 'bindings[].members' --filter 'bindings.role=roles/run.invoker AND bindings.members=allUsers' --format 'value(bindings.members)')
closed=
if [ "$iam_off" = true ] || [ -n "$public" ]; then
  echo "== $SERVICE deployed at $url, commit $commit, behind the $front front: curl -fsS $url/v1/health"
else
  closed=1
  echo "!! $SERVICE deployed at $url, commit $commit, and closed: no allUsers invoker and the invoker IAM check on, so it answers 403. A person opens it: gcloud run services add-iam-policy-binding $SERVICE --project $project --region $region --member=allUsers --role=roles/run.invoker (where an organisation policy refuses allUsers: gcloud run services update $SERVICE --project $project --region $region --no-invoker-iam-check)" >&2
fi

cat <<EOF
== the grants $ACCOUNT needs, made by a person, never by this script:
   bq query --project_id=$project --location=EU --use_legacy_sql=false 'GRANT \`roles/bigquery.dataEditor\` ON SCHEMA \`$project.$DATASET\` TO "serviceAccount:$ACCOUNT"'
   gcloud projects add-iam-policy-binding $project --member=serviceAccount:$ACCOUNT --role=roles/bigquery.jobUser --condition=None
EOF
if [ "$front" = mapping ]; then
  cat <<EOF
== the front, a domain mapping, made by a person, never by this script:
   1. rational.delivery verified for the account that makes the mapping (gcloud domains verify rational.delivery)
   2. gcloud beta run domain-mappings create --service $SERVICE --domain $DOMAIN --region $region --project $project
   3. in the Cloudflare zone rational.delivery: CNAME telemetry -> ghs.googlehosted.com, DNS only (unproxied)
   Google's managed certificate follows the mapping; then: curl -fsS https://$DOMAIN/v1/health
EOF
else
  cat <<EOF
== the front, a Cloudflare Worker, made by a person, never by this script:
   the route $DOMAIN/* to a Worker that forwards each request, its headers unchanged, to $url:
   export default { fetch: (request) => { const to = new URL(request.url); to.host = '${url#https://}'; return fetch(new Request(to, request)); } };
   then: curl -fsS https://$DOMAIN/v1/health
EOF
fi
[ -z "$closed" ] || exit 1
