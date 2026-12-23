#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
mkdir -p extensions

curl --fail --show-error --location https://github.com/sqliteai/sqlite-sync/releases/download/1.2.4/cloudsync-linux-x86_64-1.2.4.tar.gz \
  | tar -xz -C extensions
