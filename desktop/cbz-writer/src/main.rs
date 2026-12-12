use std::fs::File;
use std::io::{self, BufReader, BufWriter, Read, Seek, Write};
use std::os::fd::FromRawFd;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const MAX_NAME_BYTES: usize = 512;
const MAX_IMAGE_BYTES: u32 = 32 * 1024 * 1024;
const BUFFER_BYTES: usize = 128 * 1024;

fn numbered(value: &str) -> bool {
    value.len() >= 5 && value.bytes().all(|b| b.is_ascii_digit())
}

fn valid_name(name: &str) -> bool {
    let Some((chapter, page)) = name.split_once('/') else {
        return false;
    };
    let Some((number, title)) = chapter.split_once('-') else {
        return false;
    };
    let Some((page_number, extension)) = page.split_once('.') else {
        return false;
    };
    numbered(number)
        && !title.is_empty()
        && !title.bytes().any(|b| b < 32 || b"/\\:*?\"<>|".contains(&b))
        && numbered(page_number)
        && matches!(extension, "jpg" | "png" | "webp" | "gif" | "avif" | "bmp")
}

fn write_archive<W: Write + Seek>(mut input: impl Read, output: W) -> io::Result<W> {
    let mut archive = ZipWriter::new(output);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let mut written = false;
    let mut name = [0; MAX_NAME_BYTES];
    loop {
        // Each entry is a little-endian name length, image length, then UTF-8 name and image bytes.
        let mut header = [0; 6];
        if input.read(&mut header[..1])? == 0 {
            break;
        }
        input.read_exact(&mut header[1..])?;
        let name_len = usize::from(u16::from_le_bytes([header[0], header[1]]));
        let image_len = u32::from_le_bytes([header[2], header[3], header[4], header[5]]);
        if !(1..=MAX_NAME_BYTES).contains(&name_len) || !(1..=MAX_IMAGE_BYTES).contains(&image_len)
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "漫画图片长度无效",
            ));
        }
        input.read_exact(&mut name[..name_len])?;
        let filename = std::str::from_utf8(&name[..name_len])
            .ok()
            .filter(|name| valid_name(name))
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "漫画图片名称无效"))?;
        archive.start_file(filename, options)?;
        let size = u64::from(image_len);
        if io::copy(&mut input.by_ref().take(size), &mut archive)? != size {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "漫画图片未写完",
            ));
        }
        written = true;
    }
    if !written {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "漫画没有可导出的图片",
        ));
    }
    Ok(archive.finish()?)
}

fn run() -> io::Result<()> {
    // The desktop host opens the user-selected temporary file and passes its descriptor as FD 3.
    let output = unsafe { File::from_raw_fd(3) };
    let input = BufReader::with_capacity(BUFFER_BYTES, io::stdin().lock());
    let mut output = write_archive(input, BufWriter::with_capacity(BUFFER_BYTES, output))?;
    output.flush()?;
    output.get_ref().sync_all()
}

fn main() {
    if let Err(error) = run() {
        eprintln!("{error}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, SeekFrom};
    use zip::ZipArchive;

    fn entry(name: &str, image: &[u8]) -> Vec<u8> {
        let mut bytes = (name.len() as u16).to_le_bytes().to_vec();
        bytes.extend((image.len() as u32).to_le_bytes());
        bytes.extend(name.as_bytes());
        bytes.extend(image);
        bytes
    }

    #[test]
    fn keeps_unicode_paths_and_page_order() -> io::Result<()> {
        let expected = [
            ("00001-第一话/00001.jpg", b"a"),
            ("00001-第一话/00002.png", b"b"),
            ("00002-第二话/00001.webp", b"c"),
        ];
        let bytes: Vec<_> = expected
            .iter()
            .flat_map(|(name, image)| entry(name, *image))
            .collect();
        let mut archive = ZipArchive::new(write_archive(&bytes[..], Cursor::new(Vec::new()))?)?;
        assert_eq!(archive.len(), expected.len());
        for (index, (name, image)) in expected.iter().enumerate() {
            let mut member = archive.by_index(index)?;
            let mut content = Vec::new();
            member.read_to_end(&mut content)?;
            assert_eq!(member.name()?, *name);
            assert_eq!(content, *image);
        }
        assert!(write_archive(&bytes[..bytes.len() - 1], Cursor::new(Vec::new())).is_err());
        assert!(!valid_name("00001-../00001.jpg/../../outside"));
        Ok(())
    }

    #[test]
    fn writes_zip64_offsets_past_four_gib() -> io::Result<()> {
        let path = std::env::temp_dir().join(format!("yytv-cbz-zip64-{}", std::process::id()));
        let mut output = File::options()
            .create_new(true)
            .read(true)
            .write(true)
            .open(&path)?;
        std::fs::remove_file(path)?;
        let offset = 1_u64 << 32;
        output.seek(SeekFrom::Start(offset))?;
        let bytes = entry("00001-卷/00001.jpg", b"image");
        let mut archive = ZipArchive::new(write_archive(&bytes[..], output)?)?;
        let mut member = archive.by_index(0)?;
        let mut content = Vec::new();
        member.read_to_end(&mut content)?;
        assert!(member.data_start().is_some_and(|start| start > offset));
        assert_eq!(content, b"image");
        Ok(())
    }
}
