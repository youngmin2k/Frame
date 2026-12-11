use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    os::windows::ffi::OsStrExt,
    path::{Component, Path, Prefix},
};
use windows::{
    Data::Pdf::{PdfDocument, PdfPageRenderOptions},
    Graphics::Imaging::BitmapEncoder,
    Storage::{
        StorageFile,
        Streams::{DataReader, InMemoryRandomAccessStream},
    },
    Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
    core::HSTRING,
};

const MAX_EDGE: f32 = 960.0;
const WRONG_PASSWORD: u32 = 0x8007_052b; // HRESULT_FROM_WIN32(ERROR_WRONG_PASSWORD)
const UNSUPPORTED_ENCRYPTION: u32 = 0x8004_8040;

pub(crate) fn pdf_page(path: &Path, page: u32) -> Result<Value, String> {
    unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(crate::err)?;
    let result = render_page(path, page);
    unsafe { RoUninitialize() };
    result
}

fn render_page(path: &Path, index: u32) -> Result<Value, String> {
    let file = StorageFile::GetFileFromPathAsync(&storage_path(path))
        .and_then(|operation| operation.join())
        .map_err(crate::err)?;
    let document = PdfDocument::LoadFromFileAsync(&file)
        .and_then(|operation| operation.join())
        .map_err(|error| match error.code().0 as u32 {
            WRONG_PASSWORD => "Password-protected PDF".to_owned(),
            UNSUPPORTED_ENCRYPTION => "Unsupported PDF encryption".to_owned(),
            _ => "This PDF could not be opened".to_owned(),
        })?;
    let count = document.PageCount().map_err(crate::err)?;
    if index >= count {
        return Err("PDF page not found.".into());
    }

    let page = document.GetPage(index).map_err(crate::err)?;
    let size = page.Size().map_err(crate::err)?;
    if !size.Width.is_finite()
        || !size.Height.is_finite()
        || size.Width <= 0.0
        || size.Height <= 0.0
    {
        return Err("Invalid PDF page size.".into());
    }
    let scale = MAX_EDGE / size.Width.max(size.Height);
    let options = PdfPageRenderOptions::new().map_err(crate::err)?;
    options
        .SetDestinationWidth((size.Width * scale).round().max(1.0) as u32)
        .map_err(crate::err)?;
    options
        .SetDestinationHeight((size.Height * scale).round().max(1.0) as u32)
        .map_err(crate::err)?;
    options
        .SetBitmapEncoderId(BitmapEncoder::JpegEncoderId().map_err(crate::err)?)
        .map_err(crate::err)?;
    options
        .SetIsIgnoringHighContrast(true)
        .map_err(crate::err)?;

    let stream = InMemoryRandomAccessStream::new().map_err(crate::err)?;
    page.RenderWithOptionsToStreamAsync(&stream, &options)
        .and_then(|operation| operation.join())
        .map_err(crate::err)?;
    let length = stream.Size().map_err(crate::err)?;
    if !(1..=4 * 1024 * 1024).contains(&length) {
        return Err("PDF preview exceeds the image limit.".into());
    }
    let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0).map_err(crate::err)?)
        .map_err(crate::err)?;
    let received = reader
        .LoadAsync(length as u32)
        .and_then(|operation| operation.join())
        .map_err(crate::err)?;
    if received as u64 != length {
        return Err("The PDF preview was incomplete.".into());
    }
    let mut bytes = vec![0; length as usize];
    reader.ReadBytes(&mut bytes).map_err(crate::err)?;
    Ok(
        json!({ "pageCount": count, "image": format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)) }),
    )
}

fn storage_path(path: &Path) -> HSTRING {
    // Board archives use forward slashes and canonical Windows paths may carry an extended prefix.
    // StorageFile expects ordinary Windows paths for drive letters and UNC shares.
    let separator = u16::from(b'\\');
    let mut units: Vec<_> = path
        .as_os_str()
        .encode_wide()
        .map(|unit| {
            if unit == u16::from(b'/') {
                separator
            } else {
                unit
            }
        })
        .collect();
    if let Some(Component::Prefix(prefix)) = path.components().next() {
        match prefix.kind() {
            Prefix::VerbatimDisk(_) => {
                units.drain(..4);
            }
            Prefix::VerbatimUNC(_, _) => {
                units.drain(2..8);
            }
            _ => {}
        }
    }
    HSTRING::from_wide(&units)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_pdf_asset_paths_for_windows_storage() {
        for (source, expected) in [
            (r"C:/Frame/assets/Board.pdf", r"C:\Frame\assets\Board.pdf"),
            (r"\\?\D:\Source\Protected.pdf", r"D:\Source\Protected.pdf"),
            (r"\\?\UNC\host\share\Board.pdf", r"\\host\share\Board.pdf"),
        ] {
            assert_eq!(storage_path(Path::new(source)).to_string_lossy(), expected);
        }
    }
}
