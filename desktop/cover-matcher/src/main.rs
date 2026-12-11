use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{self, BufRead, Write};

const WIDTH: usize = 9;
const HEIGHT: usize = 8;
const REGIONS: usize = 20;
const MAX_ROWS: usize = 150_000;
const MAX_CHUNK: usize = 96;
const MAX_INDEXES: usize = 4;
const NO_MATCH: u8 = 127;

mod hex {
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(bits: &u64, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&format!("{bits:x}"))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
        let value = String::deserialize(deserializer)?;
        u64::from_str_radix(&value, 16).map_err(serde::de::Error::custom)
    }
}

#[derive(Clone, Deserialize, Serialize)]
struct Hash {
    #[serde(with = "hex")]
    bits: u64,
    color: [f64; 3],
    aspect: f64,
}

#[derive(Deserialize, Serialize)]
struct Signature {
    #[serde(flatten)]
    whole: Hash,
    center: Option<Hash>,
    #[serde(default)]
    regions: Vec<Hash>,
}

impl Signature {
    fn valid(&self) -> bool {
        self.regions.len() <= REGIONS - 2
            && std::iter::once(&self.whole)
                .chain(self.center.as_ref())
                .chain(&self.regions)
                .all(|hash| {
                    hash.aspect.is_finite()
                        && hash.aspect > 0.0
                        && hash
                            .color
                            .iter()
                            .all(|channel| (0.0..=255.0).contains(channel))
                })
    }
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
    Hash {
        pixels: Vec<u8>,
        aspect: f64,
    },
    Append {
        index: u32,
        rows: Vec<Vec<Signature>>,
    },
    Match {
        index: u32,
        reference: Signature,
    },
    Drop {
        index: u32,
    },
}

type Indexes = HashMap<u32, Vec<Vec<Signature>>>;

fn execute(indexes: &mut Indexes, command: Command) -> Result<Value, &'static str> {
    match command {
        Command::Hash { pixels, aspect } => Ok(json!(fingerprint(&pixels, aspect))),
        Command::Drop { index } => {
            indexes.remove(&index);
            Ok(Value::Null)
        }
        Command::Append { index, mut rows } => {
            if rows.len() > MAX_CHUNK
                || rows
                    .iter()
                    .any(|row| row.len() > 2 || row.iter().any(|hash| !hash.valid()))
                || !indexes.contains_key(&index) && indexes.len() >= MAX_INDEXES
            {
                return Err("cover index limit exceeded");
            }
            let previous = indexes.entry(index).or_default();
            if previous.len() + rows.len() > MAX_ROWS {
                return Err("cover index limit exceeded");
            }
            previous.append(&mut rows);
            Ok(json!(previous.len()))
        }
        Command::Match { index, reference } => {
            if !reference.valid() {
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
    let mut output = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let line = line?;
        if line.len() > 850_000 {
            break;
        }
        let Ok(request) = serde_json::from_str::<Request>(&line) else {
            break;
        };
        let response = match execute(&mut indexes, request.command) {
            Ok(result) => json!({"id": request.id, "result": result}),
            Err(error) => json!({"id": request.id, "error": error}),
        };
        serde_json::to_writer(&mut output, &response)?;
        writeln!(output)?;
        output.flush()?;
    }
    Ok(())
}
