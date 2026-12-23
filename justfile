set shell := ["bash", "-c"]
set dotenv-path := "apps/backend/.env"
set dotenv-override := true

start_frontend_dev:
    bun run --cwd apps/frontend dev

build_frontend:
    bun run --cwd apps/frontend --no-env-file build --mode prod

frontend_deploy: build_frontend
    cd apps/frontend && firebase deploy --project selfhostzero --only hosting:olanote

start_backend:
    cargo run --manifest-path apps/backend/Cargo.toml

start:
    #!/usr/bin/env bash
    set -euo pipefail
    scripts/start-gcs.sh
    just start_backend &
    backend_pid=$!
    trap 'kill "$backend_pid" 2>/dev/null || true' EXIT
    until curl --fail --silent --output /dev/null http://127.0.0.1:3001/health; do
      kill -0 "$backend_pid" 2>/dev/null || exit 1
      sleep 1
    done
    just start_frontend_dev
