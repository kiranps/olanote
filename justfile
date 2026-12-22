set shell := ["bash", "-c"]

start_frontend_dev:
    bun run --cwd apps/frontend dev

start_backend:
    podman-compose down --remove-orphans
    podman-compose up -d --build --remove-orphans

start:
    #!/usr/bin/env bash
    set -euo pipefail
    just start_backend &
    backend_pid=$!
    trap 'kill "$backend_pid" 2>/dev/null || true' EXIT
    just start_frontend_dev
