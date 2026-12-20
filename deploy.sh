#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

docker buildx build --platform linux/arm64 --load -t verekia/rc .
docker save verekia/rc | gzip | ssh midgar docker load
ssh midgar docker compose up -d --no-deps --pull never --wait rc
