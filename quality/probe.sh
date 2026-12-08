#!/usr/bin/env bash
#   rational-trains/quality/probe.sh deploy   build the probe's image, create or update the job, run it once, and
#                                             create or update its trigger, every 5 minutes
# No role is granted here: the job runs as ci-tester, its trigger calls it as claude-agent.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
rt=$(cd "$here/.." && pwd)
root=$(cd "$rt/.." && pwd)
config="$rt/lib/config.mjs"

[ "${1:-}" = deploy ] && [ $# -eq 1 ] || { echo "usage: rational-trains/quality/probe.sh deploy" >&2; exit 2; }

targets=$(node "$here/probe.mjs" --check)
if [ -z "$targets" ]; then
  echo "== no targets file (RT_PROBE_TARGETS): nothing deployed. The probe is a product's: it deploys from the checkout whose rational-trains.product.conf names RT_PROBE_TARGETS, and this one names none"
  exit 0
fi
PROJECT=$(node "$config" project)
DATASET=$(node "$config" dataset)
OWNER=$(node "$config" repoOwner)
NAME=$(node "$config" repoName)
REGION=$(node "$config" region)
JOB=$(node "$config" probeJob)
REPOSITORY=$(node "$config" runnerRepository)
RUNNER=ci-tester@$PROJECT.iam.gserviceaccount.com
CALLER=claude-agent@$PROJECT.iam.gserviceaccount.com
deployment=$(node "$rt/lib/files.mjs" --deployment) || { echo "!! RT_DEPLOYMENT cannot be read: nothing is deployed under an unknown deployment" >&2; exit 1; }
env_vars="RT_GCP_PROJECT=$PROJECT,RT_DATASET=$DATASET,RT_REPO_OWNER=$OWNER,RT_REPO_NAME=$NAME,RT_PROBE_TARGETS=$targets"
install_id=$(node "$rt/lib/files.mjs" --install-id) || { echo "!! the install's id cannot be read: nothing is deployed under an unknown install" >&2; exit 1; }
if [ -n "$deployment" ]; then
  env_vars="$env_vars,RT_DEPLOYMENT=$deployment"
fi
# #674: the job stamps and reads its rows under the install's key, as this machine does.
if [ -n "$install_id" ]; then
  env_vars="$env_vars,RT_INSTALL_ID=$install_id"
fi
# The job and its trigger are written over only when they are this deployment's (#644): --take-job exits 1 otherwise, saying whose.
mark=$(node "$config" jobMark)
verb=create
if held=$(gcloud scheduler jobs describe "$JOB" --location "$REGION" --project "$PROJECT" --format 'value(description)' 2>/dev/null); then
  node "$config" --take-job probeJob "$held" >/dev/null
  verb=update
fi

# The tag names a commit, so the image must be that commit's code and targets.
TAG=$(git -C "$root" rev-parse --short HEAD)
if [ -n "$(git -C "$root" status --porcelain -- rational-trains "$targets")" ]; then
  echo "!! rational-trains/ or $targets has uncommitted changes: commit them first, the image is tagged $TAG" >&2
  exit 1
fi
IMAGE=$REGION-docker.pkg.dev/$PROJECT/$REPOSITORY/probe:$TAG

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
ctx=$tmp/context
mkdir -p "$ctx/rational-trains/train" "$ctx/$(dirname "$targets")"
cp -R "$rt/lib" "$rt/quality" "$ctx/rational-trains/"
cp "$rt/settings.defaults.conf" "$rt/VERSION" "$ctx/rational-trains/"
cp "$rt/train/notify.sh" "$ctx/rational-trains/train/"
cp "$root/$targets" "$ctx/$targets"
cp "$here/probe.Dockerfile" "$ctx/Dockerfile"
node "$config" --render "$here/probe-build.yaml" > "$tmp/build.yaml"
gcloud builds submit "$ctx" --project "$PROJECT" --region "$REGION" --config "$tmp/build.yaml" \
  --gcs-source-staging-dir "gs://${PROJECT}_cloudbuild/source" --substitutions "_IMAGE=$IMAGE" --quiet

gcloud run jobs deploy "$JOB" --project "$PROJECT" --region "$REGION" --image "$IMAGE" \
  --service-account "$RUNNER" --cpu 1 --memory 512Mi --task-timeout 4m --max-retries 0 \
  --set-secrets NTFY_TOPIC=ci-ntfy-topic:latest --set-env-vars "$env_vars" --quiet

if ! gcloud run jobs execute "$JOB" --project "$PROJECT" --region "$REGION" --wait --quiet; then
  echo "!! $JOB was deployed and its first run failed: nothing is scheduled. Its log names the step (the targets, the state read, the write); a state read refused for bigquery.jobs.create is the account's missing query right, a person's decision: docs/designs/quality-metrics.md, Availability" >&2
  exit 1
fi

# `jobs update http` refuses --headers, so the verb is chosen first; everything else is one command line.
gcloud scheduler jobs "$verb" http "$JOB" --location "$REGION" --project "$PROJECT" \
  --schedule '*/5 * * * *' --time-zone Etc/UTC \
  --uri "https://run.googleapis.com/v2/projects/$PROJECT/locations/$REGION/jobs/$JOB:run" --http-method POST \
  --oauth-service-account-email "$CALLER" --oauth-token-scope "https://www.googleapis.com/auth/cloud-platform" \
  --description "The availability probe (#1759): rational-trains/quality/probe.sh $mark" --quiet
echo "== $JOB: deployed at $IMAGE, its trigger ${verb}d (every 5 minutes)"
