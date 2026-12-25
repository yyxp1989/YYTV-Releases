use std::path::{Path, PathBuf};

pub const MAX_SEGMENT_BYTES: usize = 256 * 1024 * 1024;
pub const DIGEST_BYTES: usize = 32;
pub const PREFIX_BYTES: usize = 512;
pub const PART_SUFFIX: &str = ".part";
pub const FETCH_PART_SUFFIX: &str = ".fetch.part";

pub fn valid_name(name: &str) -> bool {
    name.split_once('-').is_some_and(|(index, digest)| {
        !index.starts_with('0')
            && (1..=7).contains(&index.len())
            && index.bytes().all(|byte| byte.is_ascii_digit())
            && digest.len() == 64
            && digest
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    })
}

pub fn cache_path(root: &Path, name: &str) -> PathBuf {
    root.join(format!("{name}.seg"))
}

pub fn partial_path(root: &Path, name: &str, fetching: bool) -> PathBuf {
    let suffix = if fetching {
        FETCH_PART_SUFFIX
    } else {
        PART_SUFFIX
    };
    root.join(format!("{name}{suffix}"))
}

#[derive(Default)]
pub struct PayloadPrefix(Vec<u8>);

impl PayloadPrefix {
    pub fn extend(&mut self, data: &[u8]) {
        let count = (PREFIX_BYTES - self.0.len()).min(data.len());
        self.0.extend_from_slice(&data[..count]);
    }

    // Reject recognizable error documents without excluding valid audio, TS or MP4
    // variants served by CMS sources with unreliable Content-Type headers.
    pub fn usable(&self) -> bool {
        let bytes = self.0.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&self.0);
        let bytes = bytes.trim_ascii_start();
        if bytes.is_empty() {
            return false;
        }
        let markup = [
            b"<html".as_slice(),
            b"<!doctype",
            b"<head",
            b"<body",
            b"<script",
            b"<!--",
            b"<?xml",
            b"#extm3u",
        ];
        let starts = |marker: &[u8]| {
            bytes
                .get(..marker.len())
                .is_some_and(|head| head.eq_ignore_ascii_case(marker))
        };
        if markup.into_iter().any(starts) {
            return false;
        }
        let tail = bytes[1..].trim_ascii_start().first();
        !matches!(
            (bytes[0], tail),
            (b'{', Some(b'"' | b'}')) | (b'[', Some(b'{' | b'"' | b']'))
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_error_documents_without_requiring_a_specific_media_container() {
        for error in [
            b" \n<!DOCTYPE html>".as_slice(),
            b"<?xml ",
            b"{ \"message\":",
            b"#EXTM3U",
        ] {
            let mut sample = PayloadPrefix::default();
            for chunk in error.chunks(2) {
                sample.extend(chunk);
            }
            assert!(!sample.usable());
        }
        for media in [b"\0\0\0\x18ftypmp42".as_slice(), b"ID3"] {
            let mut sample = PayloadPrefix::default();
            sample.extend(media);
            assert!(sample.usable());
        }
    }
}
