use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use std::{
    fs, io,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant, UNIX_EPOCH},
};

const INPUT_LIMIT: u64 = 128 * 1024 * 1024;
const OUTPUT_LIMIT: u64 = 256 * 1024 * 1024;
static CONVERSION: Mutex<()> = Mutex::new(());

fn executable() -> Option<PathBuf> {
    #[cfg(windows)]
    for key in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(path) = std::env::var_os(key) {
            let path = PathBuf::from(path)
                .join("Calibre2")
                .join("ebook-convert.exe");
            if path.is_file() {
                return Some(path);
            }
        }
    }
    let name = if cfg!(windows) {
        "ebook-convert.exe"
    } else {
        "ebook-convert"
    };
    std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .filter(|path| path.is_absolute())
            .map(|path| path.join(name))
            .find(|path| path.is_file())
    })
}

pub(crate) fn to_epub(source: &Path, cache: &Path) -> Result<PathBuf, String> {
    let source = fs::canonicalize(source).map_err(crate::err)?;
    let meta = source.metadata().map_err(crate::err)?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > INPUT_LIMIT {
        return Err("This book exceeds the conversion size limit.".into());
    }
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .unwrap_or_default();
    let mut hash = Sha256::new();
    hash.update(source.as_os_str().as_encoded_bytes());
    hash.update(meta.len().to_le_bytes());
    hash.update(modified.as_nanos().to_le_bytes());
    let output = cache.join(format!("{}.epub", URL_SAFE_NO_PAD.encode(hash.finalize())));
    let _slot = CONVERSION.lock().map_err(crate::err)?;
    if output.is_file() {
        return Ok(output);
    }

    let binary = executable().ok_or("Install calibre to preview this book format.")?;
    fs::create_dir_all(cache).map_err(crate::err)?;
    let temporary = tempfile::tempdir_in(cache).map_err(crate::err)?;
    let converted = temporary.path().join("book.epub");
    let configuration = temporary.path().join("config");
    fs::create_dir(&configuration).map_err(crate::err)?;
    let mut command = Command::new(binary);
    command
        .args([&source, &converted])
        .current_dir(temporary.path())
        .env("CALIBRE_CONFIG_DIRECTORY", configuration)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let mut child = command.spawn().map_err(crate::err)?;
    let deadline = Instant::now() + Duration::from_secs(60);
    let result: io::Result<bool> = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status.success()),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(100)),
            Ok(None) => {
                break Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "This book took too long to convert.",
                ));
            }
            Err(error) => break Err(error),
        }
    };
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    if !result.map_err(crate::err)? || !converted.is_file() {
        return Err("This book could not be converted. It may be protected by DRM.".into());
    }
    if converted.metadata().map_err(crate::err)?.len() > OUTPUT_LIMIT {
        return Err("This book exceeds the conversion size limit.".into());
    }
    crate::epub_document::read(&converted, 0)?;
    fs::rename(converted, &output).map_err(crate::err)?;
    Ok(output)
}
