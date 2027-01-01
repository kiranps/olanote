use anyhow::{Context, Result, bail};
use flate2::{Compression, read::GzDecoder, write::GzEncoder};
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};

pub const SNAPSHOT_INTERVAL: u64 = 10;
pub const MAX_RETRIES: usize = 6;
pub const MANIFEST_KEY: &str = "manifest.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VersionedKey {
    pub version: u64,
    pub key: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Manifest {
    pub version: u64,
    pub snapshot: VersionedKey,
    pub deltas: Vec<VersionedKey>,
}

pub fn litestream_prefix(username: &str) -> String {
    format!("user/{username}/apps/olanote/litestream")
}

pub fn object_name(username: &str, key: &str) -> String {
    format!("{}/{key}", litestream_prefix(username))
}

pub fn snapshot_key(version: u64) -> String {
    format!("snapshots/{version:016}.bin.gz")
}

pub fn delta_key(version: u64) -> String {
    format!("deltas/{version:016}-{version:016}.bin.gz")
}

pub fn valid_username(username: &str) -> bool {
    !username.is_empty()
        && username.len() <= 64
        && username
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

pub fn valid_snapshot_key(key: &str) -> bool {
    key.strip_prefix("snapshots/")
        .and_then(|rest| rest.strip_suffix(".bin.gz"))
        .is_some_and(|version| version.len() == 16 && version.bytes().all(|b| b.is_ascii_digit()))
}

pub fn valid_delta_key(key: &str) -> bool {
    key.strip_prefix("deltas/")
        .and_then(|rest| rest.strip_suffix(".bin.gz"))
        .and_then(|range| range.split_once('-'))
        .is_some_and(|(min, max)| {
            min.len() == 16
                && max.len() == 16
                && min.bytes().all(|b| b.is_ascii_digit())
                && max.bytes().all(|b| b.is_ascii_digit())
                && min <= max
        })
}

pub fn valid_key(key: &str) -> bool {
    key == MANIFEST_KEY || valid_snapshot_key(key) || valid_delta_key(key)
}

pub fn parse_manifest(bytes: &[u8]) -> Result<Manifest> {
    let manifest: Manifest = serde_json::from_slice(bytes).context("Invalid manifest JSON")?;
    if manifest.snapshot.version > manifest.version
        || manifest.snapshot.key != snapshot_key(manifest.snapshot.version)
    {
        bail!("Invalid manifest snapshot pointer");
    }
    let expected_deltas = manifest.version - manifest.snapshot.version;
    if manifest.deltas.len() as u64 != expected_deltas {
        bail!("Manifest delta count does not match version range");
    }
    for (index, delta) in manifest.deltas.iter().enumerate() {
        let expected_version = manifest.snapshot.version + index as u64 + 1;
        if delta.version != expected_version || !valid_delta_key(&delta.key) {
            bail!("Invalid manifest delta entry at index {index}");
        }
    }
    Ok(manifest)
}

pub fn encode_manifest(manifest: &Manifest) -> Result<Vec<u8>> {
    serde_json::to_vec(manifest).context("Serialize manifest JSON")
}

pub fn gzip(bytes: &[u8]) -> Result<Vec<u8>> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(bytes)?;
    Ok(encoder.finish()?)
}

pub fn gunzip(bytes: &[u8]) -> Result<Vec<u8>> {
    let mut decoder = GzDecoder::new(bytes);
    let mut out = Vec::new();
    decoder.read_to_end(&mut out)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_usernames_and_keys() {
        assert!(valid_username("kiran"));
        assert!(valid_username("user_1-test"));
        assert!(!valid_username(""));
        assert!(!valid_username("../kiran"));
        assert!(!valid_username("kiran/foo"));

        assert!(valid_key("manifest.json"));
        assert!(valid_key(&snapshot_key(0)));
        assert!(valid_key(&snapshot_key(10)));
        assert!(valid_key(&delta_key(1)));
        assert!(valid_key("deltas/0000000000000001-0000000000000005.bin.gz"));

        for invalid in [
            "../manifest.json",
            "snapshots/1.bin.gz",
            "snapshots/000000000000000a.bin.gz",
            "deltas/0000000000000005-0000000000000001.bin.gz",
            "deltas/0000000000000001.bin.gz",
            "manifest.json?generation=1",
        ] {
            assert!(!valid_key(invalid), "should reject {invalid}");
        }
    }

    #[test]
    fn parses_valid_and_rejects_invalid_manifests() {
        let manifest = Manifest {
            version: 2,
            snapshot: VersionedKey {
                version: 0,
                key: snapshot_key(0),
            },
            deltas: vec![
                VersionedKey {
                    version: 1,
                    key: delta_key(1),
                },
                VersionedKey {
                    version: 2,
                    key: delta_key(2),
                },
            ],
        };
        let encoded = encode_manifest(&manifest).unwrap();
        assert_eq!(parse_manifest(&encoded).unwrap(), manifest);

        let gap = serde_json::to_vec(&Manifest {
            version: 2,
            snapshot: VersionedKey {
                version: 0,
                key: snapshot_key(0),
            },
            deltas: vec![VersionedKey {
                version: 1,
                key: delta_key(1),
            }],
        })
        .unwrap();
        assert!(parse_manifest(&gap).is_err());

        let wrong_snapshot = serde_json::to_vec(&Manifest {
            version: 0,
            snapshot: VersionedKey {
                version: 0,
                key: snapshot_key(10),
            },
            deltas: vec![],
        })
        .unwrap();
        assert!(parse_manifest(&wrong_snapshot).is_err());
    }

    #[test]
    fn gzip_round_trips_payload() {
        let original = b"olanote cloudsync payload";
        let compressed = gzip(original).unwrap();
        assert_eq!(gunzip(&compressed).unwrap(), original);
    }
}
