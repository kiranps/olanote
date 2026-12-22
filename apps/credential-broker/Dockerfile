FROM docker.io/library/rust:1.97-bookworm AS build
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY src ./src
RUN --mount=type=cache,id=olanote-cargo-registry,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,id=olanote-broker-rust-1.97,target=/build/target,sharing=locked \
    find src -type f -name '*.rs' -exec touch {} + \
    && cargo build --release --locked \
    && install -D target/release/credential-broker /out/credential-broker

FROM docker.io/library/debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 broker \
    && install -d -o broker /data
COPY --from=build /out/credential-broker /usr/local/bin/credential-broker
ENV AUTH_DB_PATH=/data/auth.sqlite3
USER broker
EXPOSE 8080
ENTRYPOINT ["credential-broker"]
