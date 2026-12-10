use base64::{
    Engine,
    engine::general_purpose::{STANDARD, STANDARD_NO_PAD},
};
use clipboard_win::{
    Clipboard, SysResult,
    formats::{RawData, Unicode},
    get, raw, register_format,
};
use image::ImageFormat;
use scraper::{Html, Selector};
use std::{
    borrow::Cow,
    fs,
    path::{Path, PathBuf},
};

const MAX_IMAGE_BYTES: usize = 64 * 1024 * 1024;
const MAX_HTML_BYTES: usize = MAX_IMAGE_BYTES * 4 / 3 + 64 * 1024;
const MAX_SVG_BYTES: usize = 8 * 1024 * 1024;

pub(crate) enum PastedMedia {
    Image(PathBuf),
    Svg(String),
    Text(String),
}

struct ClipboardFormats {
    text: String,
    html: Option<Vec<u8>>,
    image: Option<ClipboardImage>,
    svg: Option<String>,
}

struct ClipboardImage {
    extension: &'static str,
    bytes: Vec<u8>,
}

impl ClipboardImage {
    fn from_bytes(bytes: Vec<u8>) -> Option<Self> {
        if bytes.len() > MAX_IMAGE_BYTES {
            return None;
        }
        let extension = match image::guess_format(&bytes).ok()? {
            ImageFormat::Png => "png",
            ImageFormat::Jpeg => "jpg",
            ImageFormat::Gif => "gif",
            ImageFormat::WebP => "webp",
            ImageFormat::Avif => "avif",
            ImageFormat::Bmp => "bmp",
            _ => return None,
        };
        Some(Self { extension, bytes })
    }

    fn save(self, cache: &Path) -> Result<PastedMedia, String> {
        let folder = tempfile::Builder::new()
            .prefix("clipboard-")
            .tempdir_in(cache)
            .map_err(crate::err)?;
        let name = format!("Pasted image.{}", self.extension);
        fs::write(folder.path().join(&name), self.bytes).map_err(crate::err)?;
        Ok(PastedMedia::Image(folder.keep().join(name)))
    }
}

fn registered_bytes(name: &str, limit: usize) -> Option<Vec<u8>> {
    let format = register_format(name)?.get();
    if !raw::is_format_avail(format) || raw::size(format)?.get() > limit {
        return None;
    }
    get(RawData(format)).ok()
}

fn read_formats() -> SysResult<ClipboardFormats> {
    let _clipboard = Clipboard::new_attempts(10)?;
    let text = get(Unicode).unwrap_or_default();
    let html = registered_bytes("HTML Format", MAX_HTML_BYTES);
    let image = ["GIF", "image/gif", "PNG", "image/png", "JFIF"]
        .iter()
        .find_map(|name| ClipboardImage::from_bytes(registered_bytes(name, MAX_IMAGE_BYTES)?));
    let svg = ["image/svg+xml", "SVG"]
        .iter()
        .find_map(|name| {
            let source = String::from_utf8(registered_bytes(name, MAX_SVG_BYTES)?).ok()?;
            svg_markup(&source).map(str::to_owned)
        });
    Ok(ClipboardFormats { text, html, image, svg })
}

fn svg_markup(text: &str) -> Option<&str> {
    if text.len() > MAX_SVG_BYTES {
        return None;
    }
    let source = text.trim_matches(|ch: char| ch.is_whitespace() || matches!(ch, '\u{feff}' | '\0'));
    let root = if source.starts_with("<?xml") {
        source.split_once("?>")?.1.trim_start()
    } else {
        source
    };
    root.strip_prefix("<svg")?
        .chars().next()
        .filter(|ch| ch.is_ascii_whitespace() || matches!(ch, '>' | '/'))?;
    Some(source)
}

fn figma_layers(html: &[u8]) -> bool {
    std::str::from_utf8(html).is_ok_and(|html| html.contains("(figma)") && html.contains("(figmeta)"))
}

fn html_fragment(raw: &[u8]) -> Option<&str> {
    // CF_HTML offsets count bytes from the start of the clipboard block, including its header.
    let first_tag = raw.iter().position(|byte| *byte == b'<')?;
    let header = std::str::from_utf8(&raw[..first_tag.min(4096)]).unwrap_or_default();
    let offset = |name| {
        header
            .lines()
            .filter_map(|line| line.split_once(':'))
            .find_map(|(key, value)| {
                (key == name)
                    .then(|| value.trim().parse::<usize>().ok())
                    .flatten()
            })
    };
    let range = |start, end| {
        let (start, end) = (offset(start)?, offset(end)?);
        (start < end)
            .then(|| std::str::from_utf8(raw.get(start..end)?).ok())
            .flatten()
    };
    if let Some(fragment) = range("StartFragment", "EndFragment") {
        return Some(fragment);
    }
    let document = range("StartHTML", "EndHTML").or_else(|| {
        let data = &raw[first_tag..];
        let end = data
            .iter()
            .position(|byte| *byte == 0)
            .unwrap_or(data.len());
        std::str::from_utf8(&data[..end]).ok()
    })?;
    Some(
        document
            .split_once("<!--StartFragment-->")
            .and_then(|(_, rest)| rest.split_once("<!--EndFragment-->"))
            .map_or(document, |(fragment, _)| fragment),
    )
}

fn embedded_image(source: &str) -> Option<ClipboardImage> {
    let (metadata, encoded) = source.trim().split_once(',')?;
    if !metadata.starts_with("data:image/") || !metadata.ends_with(";base64") {
        return None;
    }
    if encoded.len() > MAX_HTML_BYTES {
        return None;
    }
    let encoded: Cow<'_, [u8]> = if encoded.bytes().any(|byte| byte.is_ascii_whitespace()) {
        Cow::Owned(
            encoded
                .bytes()
                .filter(|byte| !byte.is_ascii_whitespace())
                .collect(),
        )
    } else {
        Cow::Borrowed(encoded.as_bytes())
    };
    if encoded.len() > MAX_IMAGE_BYTES.div_ceil(3) * 4 {
        return None;
    }
    let bytes = STANDARD
        .decode(&encoded)
        .or_else(|_| STANDARD_NO_PAD.decode(&encoded))
        .ok()?;
    ClipboardImage::from_bytes(bytes)
}

fn html_image(raw: &[u8]) -> Option<(bool, Option<ClipboardImage>)> {
    let fragment = Html::parse_fragment(html_fragment(raw)?);
    // Desktop Office sometimes represents pictures with VML. Browser copies use img.
    let selector = Selector::parse(r"img, v\:imagedata").expect("valid clipboard image selector");
    let mut images = fragment.select(&selector).peekable();
    images.peek()?;
    let image_only = fragment.root_element().text().all(|text| {
        text.chars().all(|character| {
            character.is_whitespace() || matches!(character, '\u{200b}' | '\u{feff}' | '\u{fffc}')
        })
    });
    let image = images
        .filter_map(|item| item.attr("src"))
        .find_map(embedded_image);
    Some((image_only, image))
}

fn encode_bitmap(image: arboard::ImageData<'_>) -> Result<ClipboardImage, String> {
    let (width, height) = (image.width, image.height);
    if width == 0
        || height == 0
        || width > 16_384
        || height > 16_384
        || image.bytes.len() > 192 * 1024 * 1024
    {
        return Err(
            "This clipboard image is too large. Save it as a file and drop it into Frame.".into(),
        );
    }
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width as u32, height as u32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder
        .write_header()
        .map_err(crate::err)?
        .write_image_data(&image.bytes)
        .map_err(crate::err)?;
    Ok(ClipboardImage {
        extension: "png",
        bytes,
    })
}

pub(crate) fn read(cache: &Path) -> Result<PastedMedia, String> {
    let ClipboardFormats { text, html, image: native_image, svg } = read_formats().map_err(crate::err)?;
    let html_image = html.as_deref().and_then(html_image);
    let svg = svg.as_deref().or_else(|| svg_markup(&text));
    if html_image.is_none() && svg.is_none() && crate::scene::web_url(text.trim()).is_some() {
        return Ok(PastedMedia::Text(text));
    }
    let (image_only, embedded) = html_image.unwrap_or_default();
    let image = match (native_image, embedded) {
        (Some(native), _) if native.extension == "gif" => Some(native),
        (_, Some(embedded)) => Some(embedded),
        (native, None) => native,
    };
    if let Some(image) = image {
        return image.save(cache);
    }
    if let Some(svg) = svg {
        return Ok(PastedMedia::Svg(svg.to_owned()));
    }
    let bitmap = arboard::Clipboard::new().map_err(crate::err)?.get_image();
    if let Ok(image) = bitmap {
        return encode_bitmap(image)?.save(cache);
    }
    if html.as_deref().is_some_and(figma_layers) {
        return Err("In Figma, use Copy/Paste as → Copy as PNG or Copy as SVG, then paste into Frame.".into());
    }
    if image_only {
        return Err("The browser copied a picture reference without its image data. Save the image and drop it into Frame.".into());
    }
    Ok(PastedMedia::Text(text))
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIF: &str = "R0lGODlhAQABAPAAAP///wAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==";

    #[test]
    fn recognizes_figma_layers_and_svg_exports() {
        assert!(figma_layers(b"<span data-metadata='<!--(figmeta)sample-->' data-buffer='<!--(figma)sample-->'></span>"));
        assert!(!figma_layers(b"<p>Copy from Figma</p>"));
        assert!(!figma_layers(b"<p>(figma)</p>"));
        let svg = r#"<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"/>"#;
        assert_eq!(svg_markup(svg), Some(svg));
        assert!(svg_markup(&format!("\u{feff}<?xml version='1.0'?>\n{svg}\0")).is_some());
        assert!(svg_markup("<svgExample />").is_none());
    }

    #[test]
    fn uses_cf_html_byte_offsets_before_decoding_office_image() {
        let article = format!("<v:imagedata src='data:image/gif;base64,{GIF}'/>");
        let before = "<html><body>Ảnh khác<img src='blob:outside-selection'>";
        let after = "</body></html>";
        let header = |html, end_html, start, end| {
            format!(
                "Version:1.0\r\nStartHTML:{html:010}\r\nEndHTML:{end_html:010}\r\nStartFragment:{start:010}\r\nEndFragment:{end:010}\r\n"
            )
        };
        let start_html = header(0, 0, 0, 0).len();
        let start = start_html + before.len();
        let end = start + article.len();
        let data = format!(
            "{}{before}{article}{after}\0",
            header(start_html, end + after.len(), start, end)
        );
        assert_eq!(html_fragment(data.as_bytes()), Some(article.as_str()));
        let (only, image) = html_image(data.as_bytes()).unwrap();
        assert!(only);
        let image = image.unwrap();
        assert_eq!(image.extension, "gif");
        assert_eq!(image.bytes, STANDARD.decode(GIF).unwrap());
    }

    #[test]
    fn marker_fallback_ignores_images_outside_the_selected_fragment() {
        let data = format!(
            "Version:0.9\r\nStartFragment:-1\r\nEndFragment:-1\r\n<html><body><img src='data:image/gif;base64,{GIF}'><!--StartFragment--><img src='https://word.example/protected'><!--EndFragment--></body></html>\0"
        );
        let (only, image) = html_image(data.as_bytes()).unwrap();
        assert!(only);
        assert!(image.is_none());
    }

    #[test]
    fn distinguishes_missing_image_data_from_text_or_link_selections() {
        let (only, image) =
            html_image(b"<span>&#8203;<img src='blob:https://word.example/guid'></span>").unwrap();
        assert!(only && image.is_none());
        let (only, image) = html_image(b"<p>Note <img src='file:///image.png'></p>").unwrap();
        assert!(!only && image.is_none());
        assert!(html_image(b"<a href='https://word.example/'>A link</a>").is_none());
    }

    #[test]
    fn imports_original_bytes_from_folded_inline_picture_data() {
        let image = embedded_image(&format!(
            "data:image/gif;base64,\n {}\t{}",
            &GIF[..20],
            &GIF[20..]
        ))
        .unwrap();
        let cache = tempfile::tempdir().unwrap();
        let PastedMedia::Image(path) = image.save(cache.path()).unwrap() else {
            panic!("expected a cached image")
        };
        assert_eq!(path.file_name().unwrap(), "Pasted image.gif");
        assert_eq!(fs::read(path).unwrap(), STANDARD.decode(GIF).unwrap());
        assert!(embedded_image("data:image/png;base64,PHNjcmlwdD4=").is_none());
        assert!(embedded_image("blob:https://word.example/guid").is_none());
    }
}
