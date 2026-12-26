use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{self, BufRead, Read, Write};

const WIDTH: usize = 9;
const HEIGHT: usize = 8;
const REGIONS: usize = 20;
const MAX_ROWS: usize = 150_000;
const MAX_CHUNK: usize = 96;
const MAX_INDEXES: usize = 4;
const MAX_SIGNATURE_BYTES: usize = 2 + REGIONS * 40;
const MAX_APPEND_BYTES: usize = 1 + MAX_CHUNK * (1 + 2 * MAX_SIGNATURE_BYTES);
const MAX_HEADER_BYTES: u64 = 256;
const PIXEL_PACKET_BYTES: usize = 8 + WIDTH * HEIGHT * REGIONS * 4;
const NO_MATCH: u8 = 127;

mod hex {
    use serde::Serializer;

    pub fn serialize<S: Serializer>(bits: &u64, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&format!("{bits:x}"))
    }
}

#[derive(Serialize)]
struct Hash {
    #[serde(serialize_with = "hex::serialize")]
    bits: u64,
    color: [f64; 3],
    aspect: f64,
}

#[derive(Serialize)]
struct Signature {
    #[serde(flatten)]
    whole: Hash,
    center: Option<Hash>,
    regions: Vec<Hash>,
}

fn take<const N: usize>(input: &mut &[u8]) -> Option<[u8; N]> {
    let (bytes, rest) = input.split_at_checked(N)?;
    *input = rest;
    bytes.try_into().ok()
}

fn read_hash(input: &mut &[u8]) -> Option<Hash> {
    let bits = u64::from_le_bytes(take(input)?);
    let mut color = [0.0; 3];
    for channel in &mut color {
        *channel = f64::from_le_bytes(take(input)?);
        if !(0.0..=255.0).contains(channel) {
            return None;
        }
    }
    let aspect = f64::from_le_bytes(take(input)?);
    (aspect.is_finite() && aspect > 0.0).then_some(Hash {
        bits,
        color,
        aspect,
    })
}

fn read_signature(input: &mut &[u8]) -> Option<Signature> {
    let [has_center, count] = take(input)?;
    if has_center > 1 || usize::from(count) > REGIONS - 2 {
        return None;
    }
    let whole = read_hash(input)?;
    let center = if has_center == 1 {
        Some(read_hash(input)?)
    } else {
        None
    };
    let mut regions = Vec::with_capacity(usize::from(count));
    for _ in 0..count {
        regions.push(read_hash(input)?);
    }
    Some(Signature {
        whole,
        center,
        regions,
    })
}

fn read_rows(mut input: &[u8]) -> Option<Vec<Vec<Signature>>> {
    let [count] = take(&mut input)?;
    if count == 0 || usize::from(count) > MAX_CHUNK {
        return None;
    }
    let mut rows = Vec::with_capacity(usize::from(count));
    for _ in 0..count {
        let [length] = take(&mut input)?;
        if length > 2 {
            return None;
        }
        let mut signatures = Vec::with_capacity(usize::from(length));
        for _ in 0..length {
            signatures.push(read_signature(&mut input)?);
        }
        rows.push(signatures);
    }
    input.is_empty().then_some(rows)
}

fn hash(rgba: &[u8], aspect: f64) -> Option<Hash> {
    let mut luminance = [0.0_f64; WIDTH * HEIGHT];
    let mut color = [0; 3];
    for (index, pixel) in rgba.chunks_exact(4).enumerate() {
        for channel in 0..3 {
            color[channel] += u32::from(pixel[channel]);
        }
        luminance[index] =
            (f64::from(pixel[0]) * 3.0 + f64::from(pixel[1]) * 6.0 + f64::from(pixel[2])) / 10.0;
    }
    if luminance.iter().copied().fold(f64::NEG_INFINITY, f64::max)
        - luminance.iter().copied().fold(f64::INFINITY, f64::min)
        < 28.0
    {
        return None;
    }
    let mut bits = 0;
    for row in luminance.chunks_exact(WIDTH) {
        for pair in row.windows(2) {
            bits = (bits << 1) | u64::from(pair[0] > pair[1]);
        }
    }
    Some(Hash {
        bits,
        color: color.map(|channel| f64::from(channel) / luminance.len() as f64),
        aspect,
    })
}

fn fingerprint(pixels: &[u8], aspect: f64) -> Option<Signature> {
    const REGION_BYTES: usize = WIDTH * HEIGHT * 4;
    if pixels.len() != REGIONS * REGION_BYTES || !aspect.is_finite() || aspect <= 0.0 {
        return None;
    }
    let mut regions = pixels.chunks_exact(REGION_BYTES);
    let whole = hash(regions.next()?, aspect)?;
    let center = hash(regions.next()?, aspect);
    Some(Signature {
        whole,
        center,
        regions: regions.filter_map(|rgba| hash(rgba, aspect)).collect(),
    })
}

fn hash_distance(a: &Hash, b: &Hash, aspect_tolerance: f64, color_tolerance: f64) -> u8 {
    if (a.aspect / b.aspect).ln().abs() > aspect_tolerance
        || a.color
            .iter()
            .zip(b.color)
            .any(|(a, b)| (a - b).abs() > color_tolerance)
    {
        return NO_MATCH;
    }
    (a.bits ^ b.bits).count_ones() as u8
}

fn distance(a: &Signature, b: &Signature) -> u8 {
    let full = hash_distance(&a.whole, &b.whole, 0.42, 48.0);
    let center = a
        .center
        .as_ref()
        .zip(b.center.as_ref())
        .map_or(NO_MATCH, |(a, b)| hash_distance(a, b, 0.72, 32.0) + 4);
    let whole = full.min(center);
    if whole <= 8 {
        return whole;
    }
    let regional = a
        .regions
        .iter()
        .map(|region| hash_distance(region, &b.whole, 0.25, 27.0))
        .chain(
            b.regions
                .iter()
                .map(|region| hash_distance(&a.whole, region, 0.25, 27.0)),
        )
        .min()
        .unwrap_or(NO_MATCH);
    whole.min(regional + 4)
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Command {
    HashPixels { bytes: usize },
    Append { index: u32, bytes: usize },
    Match { index: u32, bytes: usize },
    Drop { index: u32 },
}

impl Command {
    fn body_bytes(&self) -> Option<usize> {
        match *self {
            Self::Append { bytes, .. } => (2..=MAX_APPEND_BYTES).contains(&bytes).then_some(bytes),
            Self::Match { bytes, .. } => {
                (42..=MAX_SIGNATURE_BYTES).contains(&bytes).then_some(bytes)
            }
            Self::HashPixels { bytes } => (bytes == PIXEL_PACKET_BYTES).then_some(bytes),
            _ => Some(0),
        }
    }
}

type Indexes = HashMap<u32, Vec<Vec<Signature>>>;

fn execute(
    indexes: &mut Indexes,
    command: Command,
    mut body: &[u8],
) -> Result<Value, &'static str> {
    match command {
        Command::HashPixels { .. } => {
            let aspect = f64::from_le_bytes(take(&mut body).ok_or("invalid aspect ratio")?);
            Ok(json!(fingerprint(body, aspect)))
        }
        Command::Drop { index } => {
            indexes.remove(&index);
            Ok(Value::Null)
        }
        Command::Append { index, .. } => {
            if !indexes.contains_key(&index) && indexes.len() >= MAX_INDEXES {
                return Err("cover index limit exceeded");
            }
            let mut rows = read_rows(body).ok_or("invalid cover index rows")?;
            let previous = indexes.entry(index).or_default();
            if previous.len() + rows.len() > MAX_ROWS {
                return Err("cover index limit exceeded");
            }
            previous.append(&mut rows);
            Ok(json!(previous.len()))
        }
        Command::Match { index, .. } => {
            let reference = read_signature(&mut body).ok_or("invalid reference")?;
            if !body.is_empty() {
                return Err("invalid reference");
            }
            let rows = indexes.get(&index).ok_or("cover index unavailable")?;
            let matches: Vec<_> = rows
                .iter()
                .enumerate()
                .filter_map(|(row, hashes)| {
                    let score = hashes.iter().map(|hash| distance(&reference, hash)).min()?;
                    (score <= 8).then_some((row, score))
                })
                .collect();
            Ok(json!(matches))
        }
    }
}

#[derive(Deserialize)]
struct Request {
    id: u32,
    #[serde(flatten)]
    command: Command,
}

fn main() -> io::Result<()> {
    let mut indexes = Indexes::new();
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let mut header = Vec::new();
    let mut body = Vec::new();
    loop {
        header.clear();
        let read = (&mut input)
            .take(MAX_HEADER_BYTES + 1)
            .read_until(b'\n', &mut header)?;
        if read == 0 || read as u64 > MAX_HEADER_BYTES || header.last() != Some(&b'\n') {
            break;
        }
        let Ok(request) = serde_json::from_slice::<Request>(&header) else {
            break;
        };
        let Some(bytes) = request.command.body_bytes() else {
            break;
        };
        body.resize(bytes, 0);
        input.read_exact(&mut body)?;
        let response = match execute(&mut indexes, request.command, &body) {
            Ok(result) => json!({"id": request.id, "result": result}),
            Err(error) => json!({"id": request.id, "error": error}),
        };
        serde_json::to_writer(&mut output, &response)?;
        writeln!(output)?;
        output.flush()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binary_samples_generate_the_expected_fingerprint() {
        let pixels: Vec<_> = (0..WIDTH * HEIGHT * REGIONS * 4)
            .map(|i| if i % 4 == 3 { 255 } else { (i % 251) as u8 })
            .collect();
        let aspect = 0.7_f64;
        let mut packet = aspect.to_le_bytes().to_vec();
        packet.extend(&pixels);
        let mut indexes = Indexes::new();
        let original = json!(fingerprint(&pixels, aspect));
        let binary = execute(
            &mut indexes,
            Command::HashPixels {
                bytes: packet.len(),
            },
            &packet,
        )
        .unwrap();
        assert_eq!(original, binary);
    }

    #[test]
    fn binary_index_preserves_empty_rows_and_rejects_trailing_data() {
        let mut signature = vec![0, 0];
        signature.extend_from_slice(&u64::MAX.to_le_bytes());
        for value in [127.125_f64, 128.5, 64.25, 0.739_127_84] {
            signature.extend_from_slice(&value.to_le_bytes());
        }
        let mut rows = vec![2, 0, 1];
        rows.extend_from_slice(&signature);
        let mut indexes = Indexes::new();
        let append = |bytes| Command::Append { index: 1, bytes };
        assert_eq!(
            execute(&mut indexes, append(rows.len()), &rows).unwrap(),
            json!(2)
        );
        rows.push(0);
        assert!(execute(&mut indexes, append(rows.len()), &rows).is_err());
        assert_eq!(indexes[&1].len(), 2);
        let query = Command::Match {
            index: 1,
            bytes: signature.len(),
        };
        assert_eq!(
            execute(&mut indexes, query, &signature).unwrap(),
            json!([[1, 0]])
        );
    }
}
