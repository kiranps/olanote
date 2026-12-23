# Build from the repository root: docker build --platform linux/amd64 -f apps/backend/Dockerfile .
FROM docker.io/library/rust:1-bookworm AS build
WORKDIR /app/apps/backend
COPY apps/backend/Cargo.toml apps/backend/Cargo.lock ./
COPY apps/backend/src/ src/
COPY apps/frontend/src/data/db/migrations/*.sql /app/apps/frontend/src/data/db/migrations/
COPY apps/backend/scripts/download-extension.sh scripts/
RUN bash scripts/download-extension.sh \
    && cargo build --release --locked

FROM docker.io/library/debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends libssl3 ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/apps/backend/target/release/olanote-sync /server
COPY --from=build /app/apps/backend/extensions/cloudsync.so /extensions/cloudsync.so
ENV SQLITE_SYNC_EXTENSION=/extensions/cloudsync.so \
    OLANOTE_HOST=0.0.0.0 \
    PORT=3001
EXPOSE 3001
USER 65532:65532
ENTRYPOINT ["/server"]
