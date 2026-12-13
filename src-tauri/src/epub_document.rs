use base64::{Engine, engine::general_purpose::STANDARD};
use image::{ImageFormat, ImageReader};
use percent_encoding::percent_decode_str;
use quick_xml::{
    Reader, XmlVersion,
    escape::{escape, resolve_predefined_entity},
    events::{BytesStart, Event},
};
use scraper::{ElementRef, Html, Selector};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs::File,
    io::{Cursor, Read},
    path::Path,
};
use zip::ZipArchive;

const MAX_ARCHIVE_BYTES: u64 = 384 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES: usize = 24_000;
const MAX_CHAPTERS: usize = 2_048;
const MAX_MARKUP_BYTES: u64 = 2 * 1024 * 1024;
const MAX_STYLESHEET_BYTES: u64 = 192 * 1024;
const MAX_IMAGE_BYTES: u64 = 3 * 1024 * 1024;
const MAX_EMBEDDED_BYTES: usize = 9 * 1024 * 1024;
const MAX_PREVIEW_BYTES: usize = MAX_EMBEDDED_BYTES + 2 * 1024 * 1024;
const INVALID_PACKAGE: &str = "The EPUB package cannot be read.";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EpubChapter {
    chapter_count: usize,
    chapters: Vec<String>,
    title: String,
    html: String,
    body_attributes: String,
    fixed_layout: bool,
    width: Option<u32>,
    height: Option<u32>,
    cover_image: Option<String>,
}

type Archive = ZipArchive<File>;

fn archive_fits(size: u64) -> bool {
    size <= MAX_ARCHIVE_BYTES
}

pub(crate) fn read(path: &Path, index: u32) -> Result<EpubChapter, String> {
    let file = File::open(path).map_err(|_| INVALID_PACKAGE)?;
    if !archive_fits(file.metadata().map_err(|_| INVALID_PACKAGE)?.len()) {
        return Err("This EPUB exceeds 384 MiB. Open it in your reader.".into());
    }
    let mut archive = ZipArchive::new(file).map_err(|_| INVALID_PACKAGE)?;
    if archive.len() > MAX_ARCHIVE_ENTRIES {
        return Err("This EPUB exceeds 24,000 entries. Open it in your reader.".into());
    }
    let container =
        entry(&mut archive, "META-INF/container.xml", MAX_MARKUP_BYTES).ok_or(INVALID_PACKAGE)?;
    let package_path = package_path(&container)?;
    let book = Book::load(&mut archive, &package_path)?;
    let (chapter, fixed_layout) = book
        .reading_order
        .get(index as usize)
        .ok_or("EPUB chapter not found.")?;
    let chapter_bytes = entry(&mut archive, chapter, MAX_MARKUP_BYTES).ok_or(
        "This EPUB chapter cannot be read. It may be protected or exceed the preview limit.",
    )?;
    let document = Html::parse_document(&String::from_utf8_lossy(&chapter_bytes));
    let (width, height) = if *fixed_layout {
        viewport(&document).map_or((None, None), |(width, height)| (Some(width), Some(height)))
    } else {
        (None, None)
    };
    let chapters = book.chapter_labels(&mut archive);
    let mut preview = Preview::new(&mut archive, chapter, *fixed_layout);
    if !preview.write(&document) {
        return Err("This EPUB chapter has no supported preview content.".into());
    }
    let cover_image = if index == 0 {
        book.cover.as_deref().and_then(|cover| preview.image(cover))
    } else {
        None
    };
    Ok(EpubChapter {
        chapter_count: chapters.len(),
        chapters,
        title: book.title,
        html: preview.html,
        body_attributes: preview.body_attributes,
        fixed_layout: *fixed_layout,
        width,
        height,
        cover_image,
    })
}

fn entry(archive: &mut Archive, path: &str, limit: u64) -> Option<Vec<u8>> {
    let entry = archive.by_name(path).ok()?;
    if !entry.is_file() || entry.size() == 0 || entry.size() > limit {
        return None;
    }
    let mut data = Vec::new();
    entry.take(limit + 1).read_to_end(&mut data).ok()?;
    (data.len() as u64 <= limit).then_some(data)
}

// ZIP resources are resolved by archive name only. EPUB references never reach the filesystem.
fn resource_path(base: &str, href: &str) -> Option<String> {
    let href = href.trim().split(['#', '?']).next()?;
    let href = percent_decode_str(href).decode_utf8().ok()?;
    if href.is_empty()
        || href.starts_with('/')
        || href.contains(['\\', ':'])
        || href.chars().any(char::is_control)
    {
        return None;
    }
    let mut parts: Vec<&str> = base
        .rsplit_once('/')
        .map_or_else(Vec::new, |(directory, _)| directory.split('/').collect());
    for part in href.split('/') {
        match part {
            "" | "." => (),
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

fn attribute(element: &BytesStart<'_>, key: &str) -> Option<String> {
    element
        .attributes()
        .filter_map(Result::ok)
        .find(|attr| attr.key.as_ref() == key)?
        .normalized_value(XmlVersion::Implicit1_0)
        .ok()
        .map(|value| value.into_owned())
}

fn package_path(container: &[u8]) -> Result<String, String> {
    let mut reader = Reader::from_reader(container);
    loop {
        match reader.read_event().map_err(|_| INVALID_PACKAGE)? {
            Event::Start(element) | Event::Empty(element)
                if element.local_name().as_ref() == "rootfile" =>
            {
                if let Some(path) =
                    attribute(&element, "full-path").and_then(|path| resource_path("", &path))
                {
                    return Ok(path);
                }
            }
            Event::Eof => return Err(INVALID_PACKAGE.into()),
            _ => (),
        }
    }
}

struct Resource {
    path: String,
    media_type: String,
}

struct Book {
    title: String,
    reading_order: Vec<(String, bool)>,
    epub_toc: Option<String>,
    ncx_toc: Option<String>,
    cover: Option<String>,
}

#[derive(Default)]
struct Package {
    title: String,
    fixed_layout: bool,
    resources: HashMap<String, Resource>,
    spine: Vec<(String, Option<bool>)>,
    nav: Option<String>,
    ncx: Option<String>,
    cover: Option<String>,
}

impl Package {
    fn read_element(&mut self, base: &str, element: &BytesStart<'_>) {
        match element.local_name().as_ref() {
            "meta" if attribute(element, "name").as_deref() == Some("cover") => {
                if self.cover.is_none() {
                    self.cover = attribute(element, "content");
                }
            }
            "item" => {
                let (Some(id), Some(href), Some(media_type)) = (
                    attribute(element, "id"),
                    attribute(element, "href"),
                    attribute(element, "media-type"),
                ) else {
                    return;
                };
                let Some(path) = resource_path(base, &href) else {
                    return;
                };
                let properties = attribute(element, "properties").unwrap_or_default();
                for property in properties.split_ascii_whitespace() {
                    match property {
                        "nav" => self.nav = Some(id.clone()),
                        "cover-image" => self.cover = Some(id.clone()),
                        _ => (),
                    }
                }
                self.resources.insert(id, Resource { path, media_type });
            }
            "spine" => self.ncx = attribute(element, "toc"),
            "itemref" => {
                let Some(id) = attribute(element, "idref") else {
                    return;
                };
                let properties = attribute(element, "properties").unwrap_or_default();
                let layout =
                    properties
                        .split_ascii_whitespace()
                        .find_map(|property| match property {
                            "rendition:layout-pre-paginated" => Some(true),
                            "rendition:layout-reflowable" => Some(false),
                            _ => None,
                        });
                self.spine.push((id, layout));
            }
            _ => (),
        }
    }
}

enum PackageText {
    Title,
    Layout,
}

impl Book {
    fn load(archive: &mut Archive, path: &str) -> Result<Self, String> {
        let data = entry(archive, path, MAX_MARKUP_BYTES).ok_or(INVALID_PACKAGE)?;
        let mut reader = Reader::from_reader(data.as_slice());
        let mut package = Package::default();
        let mut captured = None;
        let mut content = String::new();
        loop {
            let event = reader.read_event().map_err(|_| INVALID_PACKAGE)?;
            match event {
                Event::Start(element) => {
                    let capture = match element.local_name().as_ref() {
                        "title" if package.title.is_empty() => Some(PackageText::Title),
                        "meta"
                            if attribute(&element, "property").as_deref()
                                == Some("rendition:layout") =>
                        {
                            Some(PackageText::Layout)
                        }
                        _ => None,
                    };
                    if capture.is_some() {
                        captured = capture;
                        content.clear();
                    }
                    package.read_element(path, &element);
                }
                Event::Empty(element) => package.read_element(path, &element),
                Event::End(element) => match (element.local_name().as_ref(), &captured) {
                    ("title", Some(PackageText::Title)) => {
                        package.title = short_label(&content);
                        captured = None;
                    }
                    ("meta", Some(PackageText::Layout)) => {
                        package.fixed_layout = content.trim() == "pre-paginated";
                        captured = None;
                    }
                    _ => (),
                },
                Event::Eof => break,
                _ if captured.is_some() => append_xml_text(event, &mut content),
                _ => (),
            }
            if package.spine.len() > MAX_CHAPTERS {
                return Err("The EPUB has too many chapters to preview.".into());
            }
        }
        let reading_order = package
            .spine
            .into_iter()
            .filter_map(|(id, layout)| {
                let resource = package.resources.get(&id)?;
                matches!(
                    resource.media_type.as_str(),
                    "application/xhtml+xml" | "text/html" | "image/svg+xml"
                )
                .then(|| {
                    (
                        resource.path.clone(),
                        layout.unwrap_or(package.fixed_layout),
                    )
                })
            })
            .collect::<Vec<_>>();
        if reading_order.is_empty() {
            return Err("The EPUB has no supported chapters.".into());
        }
        let path_for = |id: Option<String>| {
            id.and_then(|id| package.resources.get(&id))
                .map(|r| r.path.clone())
        };
        let ncx_toc = path_for(package.ncx).or_else(|| {
            package
                .resources
                .values()
                .find(|r| r.media_type == "application/x-dtbncx+xml")
                .map(|r| r.path.clone())
        });
        Ok(Self {
            title: package.title,
            reading_order,
            epub_toc: path_for(package.nav),
            ncx_toc,
            cover: path_for(package.cover),
        })
    }

    fn chapter_labels(&self, archive: &mut Archive) -> Vec<String> {
        let mut labels = HashMap::new();
        if let Some(path) = self.ncx_toc.as_deref()
            && let Some(data) = entry(archive, path, MAX_MARKUP_BYTES)
        {
            labels = ncx_labels(path, &data);
        }
        if let Some(path) = self.epub_toc.as_deref()
            && let Some(data) = entry(archive, path, MAX_MARKUP_BYTES)
        {
            labels.extend(nav_labels(path, &data));
        }
        self.reading_order
            .iter()
            .enumerate()
            .map(|(index, (path, _))| {
                labels
                    .get(path)
                    .cloned()
                    .unwrap_or_else(|| format!("Chapter {}", index + 1))
            })
            .collect()
    }
}

fn short_label(value: &str) -> String {
    let prefix: String = value.chars().take(1024).collect();
    prefix
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(160)
        .collect()
}

fn append_xml_text(event: Event<'_>, target: &mut String) {
    if target.len() >= 2_048 {
        return;
    }
    match event {
        Event::Text(text) => target.push_str(&text.xml10_content()),
        Event::CData(text) => target.push_str(&text.xml10_content()),
        Event::GeneralRef(reference) => {
            if let Ok(Some(ch)) = reference.resolve_char_ref() {
                target.push(ch);
            } else if let Some(text) = resolve_predefined_entity(&reference) {
                target.push_str(text);
            }
        }
        _ => (),
    }
}

fn selector(pattern: &str) -> Selector {
    Selector::parse(pattern).expect("literal EPUB selector")
}

fn nav_labels(path: &str, data: &[u8]) -> HashMap<String, String> {
    let document = Html::parse_document(&String::from_utf8_lossy(data));
    let navs = selector("nav");
    let toc = document
        .select(&navs)
        .find(|element| {
            element
                .attr("epub:type")
                .is_some_and(|kind| kind.split_ascii_whitespace().any(|token| token == "toc"))
                || element.attr("role") == Some("doc-toc")
        })
        .or_else(|| document.select(&navs).next());
    let mut labels = HashMap::new();
    if let Some(toc) = toc {
        for link in toc.select(&selector("a[href]")) {
            let label = short_label(&link.text().collect::<String>());
            if !label.is_empty()
                && let Some(target) = link.attr("href").and_then(|href| resource_path(path, href))
            {
                labels.entry(target).or_insert(label);
            }
        }
    }
    labels
}

fn ncx_labels(path: &str, data: &[u8]) -> HashMap<String, String> {
    let mut reader = Reader::from_reader(data);
    let mut labels = HashMap::new();
    let mut stack: Vec<(Option<String>, String)> = Vec::new();
    let mut in_text = false;
    while let Ok(event) = reader.read_event() {
        match event {
            Event::Eof => break,
            Event::Start(element) | Event::Empty(element) => match element.local_name().as_ref() {
                "navPoint" => stack.push((None, String::new())),
                "text" => in_text = true,
                "content" => {
                    if let Some((target, _)) = stack.last_mut() {
                        *target =
                            attribute(&element, "src").and_then(|href| resource_path(path, &href));
                    }
                }
                _ => (),
            },
            Event::End(element) => match element.local_name().as_ref() {
                "navPoint" => {
                    if let Some((Some(target), text)) = stack.pop() {
                        let label = short_label(&text);
                        if !label.is_empty() {
                            labels.entry(target).or_insert(label);
                        }
                    }
                }
                "text" => in_text = false,
                _ => (),
            },
            _ if in_text => {
                if let Some((_, target)) = stack.last_mut() {
                    append_xml_text(event, target);
                }
            }
            _ => (),
        }
    }
    labels
}

fn viewport(document: &Html) -> Option<(u32, u32)> {
    let dimensions = document
        .select(&selector("meta[name=viewport]"))
        .next()
        .and_then(|meta| meta.attr("content"))
        .unwrap_or_default();
    let mut width = None;
    let mut height = None;
    for value in dimensions.split([',', ';']) {
        let Some((name, value)) = value.split_once('=') else {
            continue;
        };
        let size = value
            .trim()
            .parse::<u32>()
            .ok()
            .filter(|size| (1..=8192).contains(size));
        match name.trim() {
            "width" => width = size,
            "height" => height = size,
            _ => (),
        }
    }
    width.zip(height).or_else(|| {
        let svg = document.select(&selector("svg")).next()?;
        if let Some(view_box) = svg.attr("viewBox") {
            let mut values = view_box
                .split(|value: char| value.is_ascii_whitespace() || value == ',')
                .filter(|value| !value.is_empty());
            values.next()?;
            values.next()?;
            return svg_size(values.next()?).zip(svg_size(values.next()?));
        }
        svg_size(svg.attr("width")?).zip(svg_size(svg.attr("height")?))
    })
}

fn svg_size(value: &str) -> Option<u32> {
    let value = value
        .strip_suffix("px")
        .unwrap_or(value)
        .parse::<f32>()
        .ok()?;
    (1.0..=8192.0)
        .contains(&value)
        .then_some(value.round() as u32)
}

struct Preview<'a> {
    archive: &'a mut Archive,
    chapter: &'a str,
    fixed_layout: bool,
    html: String,
    body_attributes: String,
    embedded_bytes: usize,
}

impl<'a> Preview<'a> {
    fn new(archive: &'a mut Archive, chapter: &'a str, fixed_layout: bool) -> Self {
        Self {
            archive,
            chapter,
            fixed_layout,
            html: String::new(),
            body_attributes: String::new(),
            embedded_bytes: 0,
        }
    }

    fn image(&mut self, path: &str) -> Option<String> {
        let bytes = entry(self.archive, path, MAX_IMAGE_BYTES)?;
        let format = image::guess_format(&bytes).ok()?;
        let mime = match format {
            ImageFormat::Png => "image/png",
            ImageFormat::Jpeg => "image/jpeg",
            ImageFormat::Gif => "image/gif",
            ImageFormat::WebP => "image/webp",
            _ => return None,
        };
        let encoded_size = bytes.len().div_ceil(3) * 4 + 32;
        if self.embedded_bytes + encoded_size > MAX_EMBEDDED_BYTES {
            return None;
        }
        let (width, height) = ImageReader::with_format(Cursor::new(&bytes), format)
            .into_dimensions()
            .ok()?;
        if width == 0
            || height == 0
            || width > 8192
            || height > 8192
            || u64::from(width) * u64::from(height) > 24_000_000
        {
            return None;
        }
        self.embedded_bytes += encoded_size;
        Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
    }

    fn write(&mut self, document: &Html) -> bool {
        let Some(body) = document.select(&selector("body")).next() else {
            return false;
        };
        if self.fixed_layout {
            self.write_stylesheets(document);
        }
        write_attributes(&mut self.body_attributes, body, false, self.fixed_layout);
        let inner = self.html.len();
        self.write_children(body, 0, false);
        !self.html[inner..].trim().is_empty()
    }

    fn write_stylesheets(&mut self, document: &Html) {
        let mut styles = String::new();
        for node in document
            .select(&selector("head style, head link[rel=stylesheet][href]"))
            .take(8)
        {
            if let Some(resource) = node
                .attr("href")
                .and_then(|href| resource_path(self.chapter, href))
                && let Some(bytes) = entry(self.archive, &resource, MAX_STYLESHEET_BYTES)
            {
                append_css_rules(&String::from_utf8_lossy(&bytes), &mut styles);
            } else if node.value().name() == "style" {
                append_css_rules(&node.text().collect::<String>(), &mut styles);
            }
        }
        if !styles.is_empty() {
            self.html.push_str("<style>");
            self.html.push_str(&styles);
            self.html.push_str("</style>");
        }
    }

    fn write_children(&mut self, parent: ElementRef<'_>, depth: usize, in_svg: bool) {
        if depth >= 64 {
            return;
        }
        for child in parent.children() {
            if self.html.len() >= MAX_PREVIEW_BYTES {
                break;
            }
            if let Some(element) = ElementRef::wrap(child) {
                self.write_element(element, depth + 1, in_svg);
            } else if let Some(text) = child.value().as_text() {
                let safe = escape(&**text);
                if self.html.len() + safe.len() <= MAX_PREVIEW_BYTES {
                    self.html.push_str(&safe);
                }
            }
        }
    }

    fn write_element(&mut self, element: ElementRef<'_>, depth: usize, in_svg: bool) {
        let name = element.value().name();
        if matches!(
            name,
            "script"
                | "style"
                | "template"
                | "iframe"
                | "object"
                | "embed"
                | "form"
                | "button"
                | "input"
                | "textarea"
                | "select"
                | "video"
                | "audio"
                | "noscript"
                | "foreignObject"
        ) {
            return;
        }
        let in_svg = in_svg || name == "svg";
        let allowed = if in_svg {
            matches!(
                name,
                "svg"
                    | "g"
                    | "image"
                    | "rect"
                    | "circle"
                    | "ellipse"
                    | "line"
                    | "polyline"
                    | "polygon"
                    | "path"
                    | "text"
                    | "tspan"
                    | "title"
                    | "desc"
            )
        } else {
            matches!(
                name,
                "article"
                    | "section"
                    | "main"
                    | "div"
                    | "figure"
                    | "figcaption"
                    | "header"
                    | "footer"
                    | "aside"
                    | "nav"
                    | "h1"
                    | "h2"
                    | "h3"
                    | "h4"
                    | "h5"
                    | "h6"
                    | "p"
                    | "pre"
                    | "blockquote"
                    | "ul"
                    | "ol"
                    | "li"
                    | "dl"
                    | "dt"
                    | "dd"
                    | "table"
                    | "caption"
                    | "thead"
                    | "tbody"
                    | "tfoot"
                    | "tr"
                    | "td"
                    | "th"
                    | "img"
                    | "br"
                    | "hr"
                    | "span"
                    | "strong"
                    | "b"
                    | "em"
                    | "i"
                    | "u"
                    | "s"
                    | "mark"
                    | "small"
                    | "sub"
                    | "sup"
                    | "code"
                    | "kbd"
                    | "ruby"
                    | "rt"
                    | "rp"
                    | "bdi"
                    | "bdo"
            )
        };
        if !allowed {
            if !in_svg {
                self.write_children(element, depth, false);
            }
            return;
        }
        let image = if matches!(name, "img" | "image") {
            let key = if in_svg { "href" } else { "src" };
            let data = element
                .value()
                .attrs()
                .find(|(name, _)| *name == key)
                .and_then(|(_, href)| resource_path(self.chapter, href))
                .and_then(|path| self.image(&path));
            let Some(data) = data else {
                if let Some(alt) = element.attr("alt") {
                    self.html.push_str(&escape(short_label(alt)));
                }
                return;
            };
            Some((key, data))
        } else {
            None
        };
        self.html.push('<');
        self.html.push_str(name);
        write_attributes(&mut self.html, element, in_svg, self.fixed_layout);
        if let Some((key, data)) = image {
            write_attribute(&mut self.html, key, &data);
        }
        self.html.push('>');
        if !matches!(name, "br" | "hr" | "img") {
            self.write_children(element, depth, in_svg);
            self.html.push_str("</");
            self.html.push_str(name);
            self.html.push('>');
        }
    }
}

fn write_attributes(html: &mut String, element: ElementRef<'_>, in_svg: bool, fixed_layout: bool) {
    for (name, value) in element.value().attrs() {
        if value.len() > 2048 && !(in_svg && name == "d" && value.len() <= 64 * 1024) {
            continue;
        }
        if name == "style" && fixed_layout {
            let style = css_declarations(value);
            if !style.is_empty() {
                write_attribute(html, name, &style);
            }
            continue;
        }
        let text = matches!(
            name,
            "id" | "class" | "alt" | "lang" | "dir" | "role" | "aria-label" | "title"
        );
        let numeric = matches!(name, "width" | "height" | "colspan" | "rowspan" | "start")
            && value
                .bytes()
                .all(|byte| byte.is_ascii_digit() || matches!(byte, b'.' | b'%'));
        let svg = in_svg
            && matches!(
                name,
                "viewBox"
                    | "preserveAspectRatio"
                    | "d"
                    | "points"
                    | "transform"
                    | "x"
                    | "y"
                    | "x1"
                    | "y1"
                    | "x2"
                    | "y2"
                    | "cx"
                    | "cy"
                    | "r"
                    | "rx"
                    | "ry"
                    | "fill"
                    | "fill-rule"
                    | "stroke"
                    | "stroke-width"
                    | "stroke-linecap"
                    | "stroke-linejoin"
                    | "opacity"
            )
            && safe_css_value(value);
        if text || numeric || svg {
            write_attribute(html, name, value);
        }
    }
}

fn write_attribute(html: &mut String, name: &str, value: &str) {
    html.push(' ');
    html.push_str(name);
    html.push_str("=\"");
    html.push_str(&escape(value));
    html.push('"');
}

fn safe_css_value(value: &str) -> bool {
    value.bytes().all(|byte| {
        byte.is_ascii_alphanumeric()
            || matches!(
                byte,
                b' ' | b'\t'
                    | b'\n'
                    | b'\r'
                    | b'#'
                    | b'.'
                    | b'%'
                    | b','
                    | b'-'
                    | b'+'
                    | b'('
                    | b')'
                    | b'\''
                    | b'"'
            )
    }) && value.match_indices('(').all(|(index, _)| {
        let function = value[..index]
            .rsplit(|value: char| !value.is_ascii_alphanumeric() && value != '-')
            .next()
            .unwrap_or_default();
        matches!(
            function.to_ascii_lowercase().as_str(),
            "rgb"
                | "rgba"
                | "hsl"
                | "hsla"
                | "hwb"
                | "lab"
                | "lch"
                | "oklab"
                | "oklch"
                | "color"
                | "calc"
                | "min"
                | "max"
                | "clamp"
                | "repeat"
                | "minmax"
                | "fit-content"
                | "matrix"
                | "matrix3d"
                | "translate"
                | "translatex"
                | "translatey"
                | "translatez"
                | "translate3d"
                | "scale"
                | "scalex"
                | "scaley"
                | "scalez"
                | "scale3d"
                | "rotate"
                | "rotatex"
                | "rotatey"
                | "rotatez"
                | "rotate3d"
                | "skew"
                | "skewx"
                | "skewy"
                | "perspective"
                | "linear-gradient"
                | "radial-gradient"
        )
    })
}

fn css_declarations(data: &str) -> String {
    let mut css = String::new();
    for declaration in data.split(';') {
        let Some((name, value)) = declaration.split_once(':') else {
            continue;
        };
        let name = name.trim();
        let value = value.trim();
        let supported = matches!(
            name,
            "position"
                | "inset"
                | "left"
                | "right"
                | "top"
                | "bottom"
                | "z-index"
                | "width"
                | "height"
                | "max-width"
                | "max-height"
                | "min-width"
                | "min-height"
                | "display"
                | "box-sizing"
                | "float"
                | "clear"
                | "overflow"
                | "overflow-x"
                | "overflow-y"
                | "vertical-align"
                | "object-fit"
                | "object-position"
                | "margin"
                | "margin-left"
                | "margin-right"
                | "margin-top"
                | "margin-bottom"
                | "padding"
                | "padding-left"
                | "padding-right"
                | "padding-top"
                | "padding-bottom"
                | "color"
                | "background"
                | "background-color"
                | "opacity"
                | "border"
                | "border-width"
                | "border-color"
                | "border-style"
                | "border-radius"
                | "font"
                | "font-family"
                | "font-style"
                | "font-weight"
                | "font-size"
                | "line-height"
                | "letter-spacing"
                | "word-spacing"
                | "direction"
                | "text-align"
                | "text-decoration"
                | "text-indent"
                | "text-transform"
                | "white-space"
                | "writing-mode"
                | "transform"
                | "transform-origin"
                | "list-style"
                | "list-style-type"
                | "grid-template-columns"
                | "grid-template-rows"
                | "grid-column"
                | "grid-row"
                | "gap"
                | "align-items"
                | "justify-content"
        );
        if supported && value.len() <= 512 && safe_css_value(value) {
            css.push_str(name);
            css.push(':');
            css.push_str(value);
            css.push(';');
        }
    }
    css
}

fn append_css_rules(source: &str, styles: &mut String) {
    if source.len() as u64 > MAX_STYLESHEET_BYTES {
        return;
    }
    let mut clean = String::new();
    let mut source = source;
    while let Some((segment, comment)) = source.split_once("/*") {
        clean.push_str(segment);
        let Some((_, rest)) = comment.split_once("*/") else {
            return;
        };
        source = rest;
    }
    clean.push_str(source);
    for rule in clean.split('}') {
        if styles.len() >= MAX_STYLESHEET_BYTES as usize {
            break;
        }
        let Some((selectors, body)) = rule.split_once('{') else {
            continue;
        };
        let selectors = selectors.trim();
        if selectors.is_empty()
            || selectors.len() > 512
            || !selectors.bytes().all(|byte| {
                byte.is_ascii_alphanumeric()
                    || matches!(
                        byte,
                        b' ' | b'\t'
                            | b'\r'
                            | b'\n'
                            | b'.'
                            | b'#'
                            | b':'
                            | b'>'
                            | b'+'
                            | b'~'
                            | b','
                            | b'-'
                            | b'_'
                            | b'*'
                    )
            })
        {
            continue;
        }
        let declarations = css_declarations(body);
        if !declarations.is_empty() {
            styles.push_str(selectors);
            styles.push('{');
            styles.push_str(&declarations);
            styles.push('}');
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::tempdir;
    use zip::{ZipWriter, write::SimpleFileOptions};

    #[test]
    fn archive_limit_accepts_exact_size() {
        assert!(archive_fits(MAX_ARCHIVE_BYTES - 1));
        assert!(archive_fits(MAX_ARCHIVE_BYTES));
        assert!(!archive_fits(MAX_ARCHIVE_BYTES + 1));
    }

    #[test]
    fn resource_limits_count_uncompressed_bytes() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("compressed.epub");
        let mut book = ZipWriter::new(File::create(&path).unwrap());
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        let limits = [MAX_MARKUP_BYTES, MAX_STYLESHEET_BYTES, MAX_IMAGE_BYTES];
        for limit in limits {
            for size in limit - 1..=limit + 1 {
                book.start_file(size.to_string(), options).unwrap();
                std::io::copy(&mut std::io::repeat(b'a').take(size), &mut book).unwrap();
            }
        }
        let file = book.finish().unwrap();
        assert!(file.metadata().unwrap().len() < MAX_STYLESHEET_BYTES);
        drop(file);
        let mut archive = ZipArchive::new(File::open(&path).unwrap()).unwrap();
        for limit in limits {
            for size in limit - 1..=limit + 1 {
                let bytes = entry(&mut archive, &size.to_string(), limit);
                assert_eq!(
                    bytes.map(|b| b.len() as u64),
                    (size <= limit).then_some(size)
                );
            }
        }
    }

    #[test]
    fn embedded_image_budget_stops_without_charging_rejected_images() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("book.epub");
        fixture(&path, false);
        let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
        let bytes = entry(&mut archive, "OPS/art.png", MAX_IMAGE_BYTES).unwrap();
        let cost = bytes.len().div_ceil(3) * 4 + 32;
        for budget in cost - 1..=cost + 1 {
            let mut preview = Preview::new(&mut archive, "OPS/chapters/two.xhtml", false);
            let used = MAX_EMBEDDED_BYTES - budget;
            preview.embedded_bytes = used;
            let accepted = preview.image("OPS/art.png").is_some();
            assert_eq!(accepted, budget >= cost);
            assert_eq!(
                preview.embedded_bytes,
                if accepted { used + cost } else { used }
            );
        }
    }

    #[test]
    #[ignore = "writes a 384 MiB archive and 24001 ZIP entries"]
    fn reads_actual_epubs_near_archive_limits() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("limit.epub");
        let append = || {
            let file = File::options().read(true).write(true).open(&path).unwrap();
            ZipWriter::new_append(file).unwrap()
        };
        fixture(&path, false);
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for count in MAX_ARCHIVE_ENTRIES - 1..=MAX_ARCHIVE_ENTRIES + 1 {
            let entries = ZipArchive::new(File::open(&path).unwrap()).unwrap().len();
            let mut book = append();
            for i in entries..count {
                book.start_file(format!("extra/{i}"), options).unwrap();
            }
            drop(book.finish().unwrap());
            let chapter = read(&path, 1);
            if count <= MAX_ARCHIVE_ENTRIES {
                assert_eq!(chapter.unwrap().chapter_count, 2);
            } else {
                assert!(chapter.err().unwrap().contains("24,000 entries"));
            }
        }

        // Vary only the ZIP comment, keeping a valid central directory at each size.
        let padded_size = |bytes| {
            fixture(&path, false);
            let mut book = append();
            book.start_file("padding", options).unwrap();
            std::io::copy(&mut std::io::repeat(0).take(bytes), &mut book).unwrap();
            book.finish().unwrap().metadata().unwrap().len()
        };
        let overhead = padded_size(0);
        assert_eq!(
            padded_size(MAX_ARCHIVE_BYTES - 1 - overhead),
            MAX_ARCHIVE_BYTES - 1
        );
        use std::io::{Seek, SeekFrom};
        for extra in 0u16..=2 {
            let mut file = File::options().write(true).open(&path).unwrap();
            file.seek(SeekFrom::Start(MAX_ARCHIVE_BYTES - 3)).unwrap();
            file.write_all(&extra.to_le_bytes()).unwrap();
            file.write_all(&[b'x'; 2][..extra as usize]).unwrap();
            let size = file.metadata().unwrap().len();
            assert_eq!(size, MAX_ARCHIVE_BYTES - 1 + extra as u64);
            let chapter = read(&path, 0);
            if size <= MAX_ARCHIVE_BYTES {
                assert_eq!(chapter.unwrap().chapter_count, 2);
            } else {
                assert!(chapter.err().unwrap().contains("384 MiB"));
            }
            assert_eq!(file.metadata().unwrap().len(), size);
        }
    }

    fn fixture(path: &Path, fixed: bool) {
        let mut book = ZipWriter::new(File::create(path).unwrap());
        let layout = if fixed { "pre-paginated" } else { "reflowable" };
        let package = format!(
            r#"<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/">
          <metadata><dc:title>Artist &amp; reference</dc:title><meta property="rendition:layout">{layout}</meta></metadata>
          <manifest><item id="a" href="chapters/One%20page.xhtml" media-type="application/xhtml+xml"/>
          <item id="b" href="chapters/two.xhtml" media-type="application/xhtml+xml"/>
          <item id="toc" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>
          <item id="cover" href="art.png" properties="cover-image" media-type="image/png"/></manifest>
          <spine><itemref idref="a"/><itemref idref="b" properties="rendition:layout-reflowable"/></spine>
        </package>"#
        );
        let picture = image::DynamicImage::new_rgb8(4, 5);
        let mut png = Cursor::new(Vec::new());
        picture.write_to(&mut png, ImageFormat::Png).unwrap();
        for (name, data) in [
            ("mimetype", b"application/epub+zip".as_slice()),
            ("META-INF/container.xml", br#"<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>"#),
            ("OPS/book.opf", package.as_bytes()),
            ("OPS/nav.xhtml", br#"<nav epub:type="landmarks"><a href="chapters/two.xhtml">Wrong label</a></nav><nav epub:type="toc"><a href="chapters/One%20page.xhtml#intro">Opening</a><a href="chapters/two.xhtml">Second chapter</a></nav>"#),
            ("OPS/chapters/One page.xhtml", br#"<html><head><meta name="viewport" content="width=600,height=800"><link rel="stylesheet" href="../page.css"></head><body onclick="bad()"><h1>Opening</h1><p>x &amp; y</p><img alt="Art" src="../art.png"><img alt="Blocked" src="https://example.invalid/image.png"><svg viewBox="0 0 4 5"><image xlink:href="../art.png" width="4" height="5" /></svg><script>malicious()</script><form>overlays</form><iframe src="https://example.invalid"></iframe></body></html>"#),
            ("OPS/chapters/two.xhtml", b"<h1>Second</h1>"),
            ("OPS/page.css", b".safe { position:absolute; left:10px; background: image-set('host.test'); } @import 'remote.css';"),
            ("OPS/art.png", png.get_ref()),
        ] {
            book.start_file(name, SimpleFileOptions::default()).unwrap();
            book.write_all(data).unwrap();
        }
        book.finish().unwrap();
    }

    #[test]
    fn loads_navigation_and_embeds_only_local_raster_images() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("book.epub");
        fixture(&path, false);
        let start = read(&path, 0).unwrap();
        assert_eq!(start.chapters, ["Opening", "Second chapter"]);
        assert_eq!(start.chapter_count, 2);
        assert_eq!(start.title, "Artist & reference");
        assert!(!start.fixed_layout);
        assert_eq!(start.width, None);
        assert!(start.html.contains("x &amp; y"));
        assert!(start.html.contains("src=\"data:image/png;base64,"));
        assert!(start.html.contains("<image"));
        assert!(start.html.contains("href=\"data:image/png;base64,"));
        assert!(!start.html.contains("example.invalid"));
        assert!(!start.html.contains("malicious"));
        assert!(!start.html.contains("overlays"));
        assert!(!start.html.contains("onclick"));
        assert!(
            start
                .cover_image
                .unwrap()
                .starts_with("data:image/png;base64,")
        );
        assert!(read(&path, 2).is_err());
    }

    #[test]
    fn preserves_bounded_fixed_page_geometry_and_filters_stylesheets() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("book.epub");
        fixture(&path, true);
        let start = read(&path, 0).unwrap();
        assert!(start.fixed_layout);
        assert_eq!((start.width, start.height), (Some(600), Some(800)));
        assert!(start.html.contains(".safe{position:absolute;left:10px;}"));
        assert!(!start.html.contains("host.test"));
        assert!(!start.html.contains("@import"));
        let second = read(&path, 1).unwrap();
        assert!(!second.fixed_layout);
        assert!(second.html.contains("<h1>Second</h1>"));
    }

    #[test]
    fn confines_resource_resolution_to_archive_paths() {
        let base = "OPS/chapter.xhtml";
        assert_eq!(
            resource_path(base, "sub/../Art%20book.png#value").as_deref(),
            Some("OPS/Art book.png")
        );
        for path in [
            "../../outside.png",
            "https://example.invalid/p.png",
            "%2Foutside.png",
            "//host/file",
            "..%5cfile",
            "%00file",
        ] {
            assert!(resource_path(base, path).is_none(), "{path}");
        }
    }

    #[test]
    fn escapes_body_attributes_and_bounds_deep_markup() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("book.epub");
        fixture(&path, true);
        let escaped = format!(
            r#"<body class="plate&quot; onload=&quot;nope" style="color:#123; background-image:url(x)" onload="not-allowed"><p>&lt;script&gt;ignored&lt;/script&gt;</p>{}beyond-depth{}</body>"#,
            "<div>".repeat(80),
            "</div>".repeat(80),
        );
        let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
        let mut preview = Preview::new(&mut archive, "OPS/chapters/One page.xhtml", true);
        assert!(preview.write(&Html::parse_document(&escaped)));
        assert_eq!(
            preview.body_attributes,
            r##" class="plate&quot; onload=&quot;nope" style="color:#123;""##
        );
        assert!(!preview.body_attributes.contains("not-allowed"));
        assert!(
            preview
                .html
                .contains("&lt;script&gt;ignored&lt;/script&gt;")
        );
        assert!(!preview.html.contains("beyond-depth"));
    }

    #[test]
    fn caps_spine_size_even_for_chapters_missing_from_the_manifest() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("big-spine.epub");
        let mut archive = ZipWriter::new(File::create(&path).unwrap());
        archive
            .start_file("book.opf", SimpleFileOptions::default())
            .unwrap();
        let manifest = format!(
            "<package><spine>{}</spine></package>",
            r#"<itemref idref="missing"/>"#.repeat(MAX_CHAPTERS + 1)
        );
        archive.write_all(manifest.as_bytes()).unwrap();
        archive.finish().unwrap();
        let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
        assert_eq!(
            Book::load(&mut archive, "book.opf").err().as_deref(),
            Some("The EPUB has too many chapters to preview.")
        );
    }
}
