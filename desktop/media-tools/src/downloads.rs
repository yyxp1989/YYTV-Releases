use crate::segment_cache::{
    cache_path, partial_path, valid_name, PayloadPrefix, DIGEST_BYTES, FETCH_PART_SUFFIX,
    MAX_SEGMENT_BYTES, PART_SUFFIX, PREFIX_BYTES,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

const MAX_BLOCK: usize = 1024 * 1024;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Request {
    List,
    Begin { name: String },
    Append { name: String, bytes: usize },
    Commit { name: String },
    Discard { name: String },
    Check { name: String },
}

fn bad() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "无效的下载分片")
}

struct Pending {
    path: PathBuf,
    file: File,
    hash: Sha256,
    prefix: PayloadPrefix,
    size: usize,
}
impl Drop for Pending {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn checked(file: &Path, digest_buffer: Option<&mut [u8]>) -> io::Result<bool> {
    if !fs::symlink_metadata(file)?.is_file() {
        return Ok(false);
    }
    let mut input = File::open(file)?;
    let length = input.metadata()?.len();
    if !((DIGEST_BYTES + 1) as u64..=(DIGEST_BYTES + MAX_SEGMENT_BYTES) as u64).contains(&length) {
        return Ok(false);
    }
    let mut expected = [0; DIGEST_BYTES];
    input.read_exact(&mut expected)?;
    let mut prefix = PayloadPrefix::default();
    let mut head = [0; PREFIX_BYTES];
    let size = ((length as usize) - DIGEST_BYTES).min(head.len());
    input.read_exact(&mut head[..size])?;
    prefix.extend(&head[..size]);
    if !prefix.usable() {
        return Ok(false);
    }
    let Some(buffer) = digest_buffer else {
        return Ok(true);
    };
    let mut hash = Sha256::new();
    hash.update(&head[..size]);
    loop {
        let read = input.read(buffer)?;
        if read == 0 {
            break;
        }
        hash.update(&buffer[..read]);
    }
    Ok(hash.finalize().as_slice() == expected)
}

pub fn serve(root: &Path, input: impl Read, output: impl Write) -> io::Result<()> {
    let mut input = BufReader::new(input);
    let mut output = BufWriter::new(output);
    let mut pending: HashMap<String, Pending> = HashMap::new();
    let mut header = String::new();
    let mut buffer = vec![0; MAX_BLOCK];
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        if entry
            .file_name()
            .to_str()
            .and_then(|name| {
                name.strip_suffix(FETCH_PART_SUFFIX)
                    .or_else(|| name.strip_suffix(PART_SUFFIX))
            })
            .is_some_and(valid_name)
        {
            fs::remove_file(entry.path())?;
        }
    }
    loop {
        header.clear();
        let read = (&mut input).take(1025).read_line(&mut header)?;
        if read == 0 {
            return Ok(());
        }
        if read > 1024 || !header.ends_with('\n') {
            return Err(bad());
        }
        let request: Request = serde_json::from_str(&header)?;
        let data = match request {
            Request::Append { bytes, .. } if (1..=MAX_BLOCK).contains(&bytes) => {
                input.read_exact(&mut buffer[..bytes])?;
                bytes
            }
            Request::Append { .. } => return Err(bad()),
            _ => 0,
        };
        let response = execute(root, &mut pending, request, &mut buffer, data);
        let reply = match response {
            Ok(value) => json!({ "value": value }),
            Err(error) => json!({ "error": error.to_string() }),
        };
        serde_json::to_writer(&mut output, &reply)?;
        output.write_all(b"\n")?;
        output.flush()?;
    }
}

fn execute(
    root: &Path,
    pending: &mut HashMap<String, Pending>,
    request: Request,
    buffer: &mut [u8],
    data: usize,
) -> io::Result<Value> {
    let name = match &request {
        Request::List => {
            let mut entries = Vec::new();
            for entry in fs::read_dir(root)? {
                let entry = entry?;
                if !entry.file_type()?.is_file() {
                    continue;
                }
                if let Some(name) = entry
                    .file_name()
                    .to_str()
                    .and_then(|name| name.strip_suffix(".seg"))
                    .filter(|name| valid_name(name))
                {
                    if checked(&entry.path(), None)? {
                        entries.push(name.to_owned());
                    }
                }
            }
            return Ok(json!(entries));
        }
        Request::Begin { name }
        | Request::Append { name, .. }
        | Request::Commit { name }
        | Request::Discard { name }
        | Request::Check { name } => name,
    };
    if !valid_name(name) {
        return Err(bad());
    }
    match request {
        Request::Begin { name } => {
            if pending.len() >= 16 || pending.contains_key(&name) {
                return Err(bad());
            }
            let path = partial_path(root, &name, false);
            let file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&path)?;
            let mut entry = Pending {
                path,
                file,
                hash: Sha256::new(),
                prefix: PayloadPrefix::default(),
                size: 0,
            };
            entry.file.write_all(&[0; DIGEST_BYTES])?;
            pending.insert(name, entry);
        }
        Request::Append { name, .. } => {
            let entry = pending.get_mut(&name).ok_or_else(bad)?;
            if entry.size + data > MAX_SEGMENT_BYTES {
                return Err(bad());
            }
            entry.file.write_all(&buffer[..data])?;
            entry.hash.update(&buffer[..data]);
            entry.prefix.extend(&buffer[..data]);
            entry.size += data;
        }
        Request::Commit { name } => {
            let mut entry = pending.remove(&name).ok_or_else(bad)?;
            if !entry.prefix.usable() {
                return Ok(json!(false));
            }
            entry.file.seek(SeekFrom::Start(0))?;
            entry.file.write_all(&entry.hash.clone().finalize())?;
            entry.file.sync_all()?;
            fs::rename(&entry.path, cache_path(root, &name))?;
        }
        Request::Discard { name } => {
            pending.remove(&name);
        }
        Request::Check { name } => {
            let file = cache_path(root, &name);
            return match checked(&file, Some(buffer)) {
                Ok(ok) => Ok(json!(if ok { DIGEST_BYTES } else { 0 })),
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(json!(0)),
                Err(error) => Err(error),
            };
        }
        Request::List => unreachable!(),
    }
    Ok(Value::Null)
}
