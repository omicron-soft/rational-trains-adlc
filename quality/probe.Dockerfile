# The availability probe's image (#1759), built by probe.sh deploy from a context it lays out as the repository is:
# rational-trains/ (lib/, quality/, train/notify.sh, the defaults and the version) and the product's targets file at
# its own path, so the settings loader reads RT_PROBE_TARGETS as it does in a checkout.
FROM node:24-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
COPY . /opt/probe/
USER node
WORKDIR /home/node
ENTRYPOINT ["node", "/opt/probe/rational-trains/quality/probe.mjs"]
