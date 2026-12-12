use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

// Track partially read files across Save As, New, and board switches. Only a
// subsequent complete read can make that path writable again in this session.
#[derive(Default)]
pub(crate) struct PartialBoards(HashMap<PathBuf, usize>);

fn key(path: &Path) -> PathBuf {
    // Resolve the parent too when the source is temporarily missing or locked.
    let resolved = path
        .canonicalize()
        .ok()
        .or_else(|| Some(path.parent()?.canonicalize().ok()?.join(path.file_name()?)))
        .unwrap_or_else(|| path.to_path_buf());
    #[cfg(windows)]
    let resolved = PathBuf::from(resolved.to_string_lossy().to_lowercase());
    resolved
}

pub(crate) fn same_path(a: &Path, b: &Path) -> bool {
    a == b || (!a.as_os_str().is_empty() && key(a) == key(b))
}

impl PartialBoards {
    pub(crate) fn record(&mut self, path: &Path, skipped: usize) {
        if skipped != 0 {
            self.0.insert(key(path), skipped);
        } else if !self.0.is_empty() {
            self.0.remove(&key(path));
        }
    }

    pub(crate) fn skipped(&self, path: &Path) -> usize {
        if self.0.is_empty() || path.as_os_str().is_empty() {
            return 0;
        }
        self.0.get(&key(path)).copied().unwrap_or_default()
    }

    pub(crate) fn check_target(&self, target: &Path) -> Result<(), String> {
        if self.skipped(target) > 0 {
            return Err("Some cards could not be loaded. Choose a different file to keep the original safe.".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{board_bundle, scene};
    use serde_json::json;
    use std::fs;

    #[test]
    fn partial_read_protects_original_across_save_as_and_board_switches() {
        let folder = tempfile::tempdir().unwrap();
        let source = folder.path().join("Original.frame");
        let copy = folder.path().join("Original copy.frame");
        let data = json!({"format":"frame","version":1,"elements":[
            {"type":"text","path":"Keep"},
            {"type":"drawing","shape":"rectangle","points":[]}
        ]});
        let contents = serde_json::to_vec(&data).unwrap();
        fs::write(&source, &contents).unwrap();
        let (board, _) = board_bundle::open(&source, folder.path()).unwrap();
        let mut loaded = scene::items(&board, Some(folder.path())).unwrap();
        let mut partial = PartialBoards::default();
        partial.record(
            &source,
            board["elements"].as_array().unwrap().len() - loaded.len(),
        );
        assert_eq!(partial.skipped(&source), 1);
        assert!(partial.check_target(&source).is_err());
        fs::create_dir(folder.path().join("sub")).unwrap();
        assert!(
            partial
                .check_target(&folder.path().join("sub/../Original.frame"))
                .is_err()
        );
        #[cfg(windows)]
        assert!(
            partial
                .check_target(&folder.path().join("ORIGINAL.frame"))
                .is_err()
        );
        loaded[0].0["path"] = "Edited".into();
        partial.check_target(&copy).unwrap();
        let scene = json!({"format":"frame","version":1,"elements":[loaded[0].0]});
        board_bundle::save(&copy, scene, &Default::default()).unwrap();
        assert_eq!(
            board_bundle::open(&copy, folder.path()).unwrap().0["elements"][0]["path"],
            "Edited"
        );
        partial.record(&copy, 0);
        assert_eq!(partial.skipped(&copy), 0);
        assert!(partial.check_target(&source).is_err());
        assert_eq!(fs::read(&source).unwrap(), contents);
        fs::remove_file(&source).unwrap();
        assert!(partial.check_target(&source).is_err());
        fs::write(&source, &contents).unwrap();
        partial.record(&source, 0);
        partial.check_target(&source).unwrap();
    }
}
