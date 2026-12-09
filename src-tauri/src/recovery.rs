//! Text the notes folder would not take is kept here, in the app's own data folder, so that a
//! quit or a relaunch cannot throw it away. The next run puts it back as notes of its own.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecoveredNote {
    name: String,
    content: String,
}

/// Replaces what is kept. An empty list removes the file.
fn save(path: &Path, notes: &[RecoveredNote]) -> Result<(), String> {
    if notes.is_empty() {
        return match fs::remove_file(path) {
            Err(err) if err.kind() != ErrorKind::NotFound => Err(err.to_string()),
            _ => Ok(()),
        };
    }
    let json = serde_json::to_vec(notes).map_err(|e| e.to_string())?;
    let temp = path.with_extension("tmp");
    let written = (|| -> std::io::Result<()> {
        if let Some(folder) = path.parent() {
            fs::create_dir_all(folder)?;
        }
        let mut file = fs::File::create(&temp)?;
        file.write_all(&json)?;
        file.sync_all()?;
        // Renamed into place, so a crash part-way leaves the copy from before, not half of this one.
        fs::rename(&temp, path)
    })();
    written.map_err(|err| {
        let _ = fs::remove_file(&temp);
        err.to_string()
    })
}

fn load(path: &Path) -> Result<Vec<RecoveredNote>, String> {
    match fs::read(path) {
        Ok(json) => serde_json::from_slice(&json).map_err(|e| e.to_string()),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(Vec::new()),
        Err(err) => Err(err.to_string()),
    }
}

fn file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("unsaved-notes.json"))
}

#[tauri::command(async)]
pub fn save_recovery(app: AppHandle, notes: Vec<RecoveredNote>) -> Result<(), String> {
    save(&file(&app)?, &notes)
}

#[tauri::command(async)]
pub fn load_recovery(app: AppHandle) -> Result<Vec<RecoveredNote>, String> {
    load(&file(&app)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("float-recovery-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        folder.join("data").join("unsaved-notes.json")
    }

    fn note(name: &str, content: &str) -> RecoveredNote {
        RecoveredNote { name: name.to_string(), content: content.to_string() }
    }

    #[test]
    fn what_is_saved_is_what_the_next_run_loads() {
        let path = scratch("round-trip");
        assert_eq!(load(&path), Ok(vec![]), "nothing kept yet");

        let notes = vec![note("a.md", "typed while offline\n"), note("日本語.md", "# 見出し")];
        save(&path, &notes).unwrap();
        assert_eq!(load(&path), Ok(notes));

        save(&path, &[note("b.md", "newer")]).unwrap();
        assert_eq!(load(&path), Ok(vec![note("b.md", "newer")]));
        let left: Vec<_> = fs::read_dir(path.parent().unwrap()).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left, ["unsaved-notes.json"], "no temp file is left behind");
        let _ = fs::remove_dir_all(path.parent().unwrap().parent().unwrap());
    }

    #[test]
    fn saving_nothing_removes_the_copy() {
        let path = scratch("clear");
        save(&path, &[]).unwrap();
        save(&path, &[note("a.md", "x")]).unwrap();
        save(&path, &[]).unwrap();
        assert!(!path.exists());
        assert_eq!(load(&path), Ok(vec![]));
        let _ = fs::remove_dir_all(path.parent().unwrap().parent().unwrap());
    }
}
