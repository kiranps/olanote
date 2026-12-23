#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
podman-compose --env-file apps/backend/.env up -d
