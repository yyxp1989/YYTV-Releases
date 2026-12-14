use serde::Serialize;

#[derive(Serialize, PartialEq, Eq, Debug)]
pub struct Size {
    width: u32,
    pub(crate) height: u32,
}
impl Size {
    fn new(width: u32, height: u32) -> Option<Self> {
        ((1..=32768).contains(&width) && (1..=32768).contains(&height))
            .then_some(Self { width, height })
    }
}

struct Bits<'a> {
    data: &'a [u8],
    offset: usize,
}
impl Bits<'_> {
    fn read(&mut self, count: usize) -> Option<u32> {
        let mut result = 0;
        for _ in 0..count {
            result = (result << 1)
                | u32::from((self.data.get(self.offset / 8)? >> (7 - self.offset % 8)) & 1);
            self.offset += 1;
        }
        Some(result)
    }
    fn skip(&mut self, count: usize) -> Option<()> {
        self.offset = self.offset.checked_add(count)?;
        (self.offset <= self.data.len() * 8).then_some(())
    }
    fn ue(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while self.read(1)? == 0 {
            zeros += 1;
            if zeros > 30 {
                return None;
            }
        }
        Some((1 << zeros) - 1 + self.read(zeros)?)
    }
    fn se(&mut self) -> Option<i32> {
        let code = self.ue()? as i32;
        Some(if code % 2 == 0 {
            -code / 2
        } else {
            (code + 1) / 2
        })
    }
}

fn rbsp(nal: &[u8]) -> Vec<u8> {
    let mut result = Vec::with_capacity(nal.len().min(8192));
    let mut zeros = 0;
    for &byte in nal.iter().take(8192) {
        if zeros == 2 && byte == 3 {
            zeros = 0;
            continue;
        }
        result.push(byte);
        zeros = if byte == 0 { zeros + 1 } else { 0 };
    }
    result
}

fn crop(reader: &mut Bits<'_>, width: u32, height: u32, chroma: u32, fields: u32) -> Option<Size> {
    let (x, y) = match chroma {
        1 => (2, 2),
        2 => (2, 1),
        0 | 3 => (1, 1),
        _ => return None,
    };
    let left = reader.ue()?;
    let right = reader.ue()?;
    let top = reader.ue()?;
    let bottom = reader.ue()?;
    Size::new(
        width.checked_sub((left + right).checked_mul(x)?)?,
        height.checked_sub((top + bottom).checked_mul(y * fields)?)?,
    )
}

fn avc(data: &[u8]) -> Option<Size> {
    let data = rbsp(data);
    let mut b = Bits {
        data: &data,
        offset: 0,
    };
    let profile = b.read(8)?;
    b.skip(16)?;
    b.ue()?;
    let mut chroma = 1;
    let mut separate = false;
    if matches!(
        profile,
        44 | 83 | 86 | 100 | 110 | 118 | 122 | 128 | 134 | 135 | 138 | 139 | 144 | 244
    ) {
        chroma = b.ue()?;
        if chroma > 3 {
            return None;
        }
        if chroma == 3 {
            separate = b.read(1)? != 0;
        }
        b.ue()?;
        b.ue()?;
        b.skip(1)?;
        if b.read(1)? != 0 {
            for index in 0..if chroma == 3 { 12 } else { 8 } {
                if b.read(1)? == 0 {
                    continue;
                }
                let mut last = 8;
                let mut next = 8;
                for _ in 0..if index < 6 { 16 } else { 64 } {
                    if next != 0 {
                        next = (last + b.se()?).rem_euclid(256);
                    }
                    if next != 0 {
                        last = next;
                    }
                }
            }
        }
    }
    b.ue()?;
    match b.ue()? {
        0 => {
            b.ue()?;
        }
        1 => {
            b.skip(1)?;
            b.se()?;
            b.se()?;
            let count = b.ue()?;
            if count > 255 {
                return None;
            }
            for _ in 0..count {
                b.se()?;
            }
        }
        2 => {}
        _ => return None,
    }
    b.ue()?;
    b.skip(1)?;
    let width = (b.ue()? + 1).checked_mul(16)?;
    let map_height = (b.ue()? + 1).checked_mul(16)?;
    let fields = 2 - b.read(1)?;
    if fields == 2 {
        b.skip(1)?;
    }
    let height = map_height.checked_mul(fields)?;
    b.skip(1)?;
    if b.read(1)? == 0 {
        Size::new(width, height)
    } else {
        crop(
            &mut b,
            width,
            height,
            if separate { 0 } else { chroma },
            fields,
        )
    }
}

fn hevc(data: &[u8]) -> Option<Size> {
    let data = rbsp(data);
    let mut b = Bits {
        data: &data,
        offset: 0,
    };
    b.skip(4)?;
    let levels = b.read(3)? as usize;
    if levels > 6 {
        return None;
    }
    b.skip(1 + 96)?;
    let mut flags = [0; 6];
    for flag in &mut flags[..levels] {
        *flag = b.read(2)?;
    }
    if levels > 0 {
        b.skip((8 - levels) * 2)?;
    }
    for flag in &flags[..levels] {
        if flag & 2 != 0 {
            b.skip(88)?;
        }
        if flag & 1 != 0 {
            b.skip(8)?;
        }
    }
    b.ue()?;
    let chroma = b.ue()?;
    if chroma > 3 {
        return None;
    }
    let separate = chroma == 3 && b.read(1)? != 0;
    let width = b.ue()?;
    let height = b.ue()?;
    if b.read(1)? == 0 {
        Size::new(width, height)
    } else {
        crop(&mut b, width, height, if separate { 0 } else { chroma }, 1)
    }
}

fn pid(bytes: &[u8]) -> u16 {
    u16::from_be_bytes([bytes[0] & 0x1f, bytes[1]])
}

fn payloads(data: &[u8], offset: usize) -> impl Iterator<Item = (u16, bool, &[u8])> {
    data[offset..].chunks_exact(188).filter_map(|packet| {
        if packet[0] != 0x47 || packet[1] & 0x80 != 0 || packet[3] & 0x10 == 0 {
            return None;
        }
        let begin = if packet[3] & 0x20 != 0 {
            5 + usize::from(packet[4])
        } else {
            4
        };
        let payload = packet.get(begin..)?;
        Some((pid(&packet[1..]), packet[1] & 0x40 != 0, payload))
    })
}

fn section(data: &[u8], offset: usize, track: u16, kind: u8) -> Option<Vec<u8>> {
    let mut section = Vec::new();
    for (_, starts, part) in payloads(data, offset).filter(|packet| packet.0 == track) {
        if starts {
            let Some(&skip) = part.first() else { continue };
            section.clear();
            section.extend_from_slice(part.get(1 + usize::from(skip)..)?);
        } else if !section.is_empty() {
            section.extend_from_slice(part);
        }
        if section.len() >= 3 && section[0] == kind {
            let size = 3 + usize::from(u16::from_be_bytes([section[1] & 0x0f, section[2]]));
            if (7..=1024).contains(&size) && section.len() >= size {
                section.truncate(size - 4);
                return Some(section);
            }
        }
    }
    None
}

fn ts(data: &[u8]) -> Option<Size> {
    let is_sync = |index| data.get(index) == Some(&0x47);
    let offset =
        (0..data.len().min(752)).find(|&i| is_sync(i) && is_sync(i + 188) && is_sync(i + 376))?;
    let pat = section(data, offset, 0, 0)?;
    let table = pat
        .get(8..)?
        .chunks_exact(4)
        .find(|row| row[..2] != [0, 0])?;
    let pmt = section(data, offset, pid(&table[2..]), 2)?;
    let info = pmt.get(10..12)?;
    let mut pos = 12 + usize::from(u16::from_be_bytes([info[0] & 0x0f, info[1]]));
    let (codec, track) = loop {
        let row = pmt.get(pos..pos + 5)?;
        if matches!(row[0], 0x1b | 0x24) {
            break (row[0], pid(&row[1..]));
        }
        pos += 5 + usize::from(u16::from_be_bytes([row[3] & 0x0f, row[4]]));
    };
    let mut elementary = Vec::with_capacity(data.len().min(128 * 1024));
    for (_, starts, mut part) in payloads(data, offset).filter(|packet| packet.0 == track) {
        if starts && part.starts_with(&[0, 0, 1]) {
            let Some(rest) = part.get(9 + usize::from(*part.get(8)?)..) else {
                continue;
            };
            part = rest;
        }
        elementary.extend_from_slice(part);
        if elementary.len() >= 128 * 1024 {
            break;
        }
    }
    let mut starts = elementary
        .windows(3)
        .enumerate()
        .filter_map(|(position, marker)| (marker == [0, 0, 1]).then_some(position + 3))
        .peekable();
    for _ in 0..128 {
        let start = starts.next()?;
        let end = starts
            .peek()
            .map_or(elementary.len(), |next| next - 3)
            .max(start);
        let nal = &elementary[start..end];
        let result = match nal.first() {
            Some(&header) if codec == 0x1b && header & 0x1f == 7 => avc(&nal[1..]),
            Some(&header) if codec == 0x24 && (header >> 1) & 0x3f == 33 && nal.len() > 2 => {
                hevc(&nal[2..])
            }
            _ => None,
        };
        if result.is_some() {
            return result;
        }
    }
    None
}

fn mp4(mut data: &[u8], depth: u8) -> Option<Size> {
    if depth > 8 {
        return None;
    }
    while data.len() >= 8 {
        let size = u32::from_be_bytes(data[..4].try_into().ok()?);
        let kind = &data[4..8];
        let (header, size) = match size {
            0 => (8, data.len()),
            1 => (
                16,
                usize::try_from(u64::from_be_bytes(data.get(8..16)?.try_into().ok()?)).ok()?,
            ),
            size => (8, size as usize),
        };
        let body = data.get(header..size)?;
        if matches!(
            kind,
            b"avc1"
                | b"avc3"
                | b"hvc1"
                | b"hev1"
                | b"mp4v"
                | b"encv"
                | b"dvh1"
                | b"dvhe"
                | b"av01"
                | b"vp09"
        ) {
            let dim = body.get(24..28)?;
            if let Some(size) = Size::new(
                u32::from(u16::from_be_bytes([dim[0], dim[1]])),
                u32::from(u16::from_be_bytes([dim[2], dim[3]])),
            ) {
                return Some(size);
            }
        }
        let children = match kind {
            b"moov" | b"trak" | b"mdia" | b"minf" | b"stbl" => Some(body),
            b"stsd" => body.get(8..),
            _ => None,
        };
        if let Some(size) = children.and_then(|value| mp4(value, depth + 1)) {
            return Some(size);
        }
        data = &data[size..];
    }
    None
}

pub fn dimensions(data: &[u8], container: &str) -> Option<Size> {
    match container {
        "mp4" => mp4(data, 0),
        "ts" => ts(data),
        _ => None,
    }
}
