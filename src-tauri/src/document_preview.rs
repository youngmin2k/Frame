use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{os::windows::ffi::OsStrExt, path::Path};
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

pub(crate) fn pdf_page(path: &Path, page: u32) -> Result<Value, String> {
    unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(crate::err)?;
    let result = render_page(path, page);
    unsafe { RoUninitialize() };
    result
}

fn render_page(path: &Path, index: u32) -> Result<Value, String> {
    // Board archive names contain forward slashes. StorageFile requires Windows separators.
    let path = path
        .as_os_str()
        .encode_wide()
        .map(|unit| {
            if unit == u16::from(b'/') {
                u16::from(b'\\')
            } else {
                unit
            }
        })
        .collect::<Vec<_>>();
    let file = StorageFile::GetFileFromPathAsync(&HSTRING::from_wide(&path))
        .and_then(|operation| operation.join())
        .map_err(crate::err)?;
    let document = PdfDocument::LoadFromFileAsync(&file)
        .and_then(|operation| operation.join())
        .map_err(crate::err)?;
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
