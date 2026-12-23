set shell := ["bash", "-c"]

start_frontend_dev:
    bun run --cwd apps/frontend dev

start_gcs:
    podman-compose up fake-gcs-server
    podman-compose run --rm -T gcs-init

start_backend: start_gcs
    #!/usr/bin/env bash
    set -euo pipefail
    export SQLITE_SYNC_EXTENSION="${SQLITE_SYNC_EXTENSION:-$PWD/apps/backend/extensions/cloudsync.so}"
    # NixOS keeps OpenSSL libraries outside the default loader search path.
    if command -v ldd >/dev/null && command -v openssl >/dev/null; then
      openssl_lib="$(ldd "$(command -v openssl)" 2>/dev/null | awk '/libssl\.so\.3 => \// {print $3; exit}')"
      if [[ -n "$openssl_lib" ]]; then
        export LD_LIBRARY_PATH="$(dirname "$openssl_lib")${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
      fi
    fi
    exec cargo run --manifest-path apps/backend/Cargo.toml

start:
    #!/usr/bin/env bash
    set -euo pipefail
    just start_backend &
    backend_pid=$!
    trap 'kill "$backend_pid" 2>/dev/null || true' EXIT
    until curl --silent --output /dev/null http://127.0.0.1:3001/sync; do
      kill -0 "$backend_pid" 2>/dev/null || exit 1
      sleep 1
    done
    just start_frontend_dev
