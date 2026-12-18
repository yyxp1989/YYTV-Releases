use image::{
    codecs::{png::PngDecoder, webp::WebPDecoder},
    DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits,
};
use std::io::Cursor;

pub fn validate(bytes: &[u8], max_pixels: u64) -> Option<&'static str> {
    let format = image::guess_format(bytes).ok()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(16000);
    limits.max_image_height = Some(100000);
    limits.max_alloc = Some(max_pixels * 8 + 1024 * 1024);
    let mut decoder: Box<dyn ImageDecoder> = match format {
        ImageFormat::Png => {
            let decoder = PngDecoder::with_limits(Cursor::new(bytes), limits.clone()).ok()?;
            if decoder.is_apng().ok()? {
                return None;
            }
            Box::new(decoder)
        }
        ImageFormat::WebP => {
            let decoder = WebPDecoder::new(Cursor::new(bytes)).ok()?;
            if decoder.has_animation() {
                return None;
            }
            Box::new(decoder)
        }
        ImageFormat::Jpeg => Box::new(
            ImageReader::with_format(Cursor::new(bytes), format)
                .into_decoder()
                .ok()?,
        ),
        _ => return None,
    };
    let (width, height) = decoder.dimensions();
    if !(1..=16000).contains(&width)
        || !(1..=100000).contains(&height)
        || u64::from(width) * u64::from(height) > max_pixels
    {
        return None;
    }
    decoder.set_limits(limits).ok()?;
    DynamicImage::from_decoder(decoder).ok()?;
    match format {
        ImageFormat::Jpeg => Some("image/jpeg"),
        ImageFormat::Png => Some("image/png"),
        ImageFormat::WebP => Some("image/webp"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_a_static_png_and_declines_over_limit_or_truncated_data() {
        let mut output = Cursor::new(Vec::new());
        DynamicImage::new_rgba8(24, 32)
            .write_to(&mut output, ImageFormat::Png)
            .unwrap();
        let bytes = output.into_inner();
        assert_eq!(validate(&bytes, 24 * 32), Some("image/png"));
        assert_eq!(validate(&bytes, 24 * 32 - 1), None);
        assert_eq!(validate(&bytes[..32], 24 * 32), None);
    }
}
