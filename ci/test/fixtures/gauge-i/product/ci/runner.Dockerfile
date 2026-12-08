FROM python:3.12-slim
COPY --from=node:24-bookworm-slim /usr/local/ /usr/local/
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/* && pip install --no-cache-dir uv==0.9.0
