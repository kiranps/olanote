FROM docker.io/library/rust:1.97-bookworm AS build
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY src ./src
RUN cargo build --release --locked

FROM docker.io/library/debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 broker \
    && install -d -o broker /data
COPY --from=build /build/target/release/credential-broker /usr/local/bin/credential-broker
ENV AUTH_DB_PATH=/data/auth.sqlite3
USER broker
EXPOSE 8080
ENTRYPOINT ["credential-broker"]
