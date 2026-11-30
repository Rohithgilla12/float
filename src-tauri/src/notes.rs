//! The notes folder is the source of truth: every top-level `.md` file in it is a note.
//! Plain functions do the work and the `#[tauri::command]` wrappers at the bottom expose them.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::UNIX_EPOCH;

const MAX_NOTE_BYTES: u64 = 1024 * 1024;

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Identifies a version of a file cheaply. It only decides which files get read;
/// whether a note changed is always settled by comparing text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stamp {
    mtime_ms: u64,
    size: u64,
}

#[derive(Debug, Serialize)]
pub struct Entry {
    name: String,
    stamp: Stamp,
    /// None when the stamp equals the one the caller already knows.
    content: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct DiskText {
    content: String,
    stamp: Stamp,
}

/// `ok` carries the new stamp. Otherwise nothing was written and `disk` holds
/// what the file contains now, or None when it does not exist.
#[derive(Debug, Serialize)]
pub struct WriteOutcome {
    ok: bool,
    stamp: Option<Stamp>,
    disk: Option<DiskText>,
}

fn is_markdown(name: &str) -> bool {
    name.len() > 3 && name.is_char_boundary(name.len() - 3) && name[name.len() - 3..].eq_ignore_ascii_case(".md")
}

fn note_path(dir: &Path, name: &str) -> Result<PathBuf, String> {
    if !dir.is_absolute() {
        return Err(format!("notes folder must be an absolute path: {}", dir.display()));
    }
    if name.is_empty() || name.contains('/') || name.contains('\\') || name.starts_with('.') || !is_markdown(name) {
        return Err(format!("invalid note name: {name:?}"));
    }
    Ok(dir.join(name))
}

fn stamp_of(meta: &fs::Metadata) -> Stamp {
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |since| since.as_millis() as u64);
    Stamp { mtime_ms, size: meta.len() }
}

fn current(path: &Path) -> Result<Option<DiskText>, String> {
    let meta = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err.to_string()),
    };
    let content = fs::read_to_string(path).map_err(|e| e.to_string())?;
    Ok(Some(DiskText { content, stamp: stamp_of(&meta) }))
}

pub fn scan(dir: &Path, known: &HashMap<String, Stamp>) -> Result<Vec<Entry>, String> {
    if !dir.is_absolute() {
        return Err(format!("notes folder must be an absolute path: {}", dir.display()));
    }
    let mut entries = Vec::new();
    for item in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let Ok(item) = item else { continue };
        let Ok(name) = item.file_name().into_string() else { continue };
        if name.starts_with('.') || !is_markdown(&name) {
            continue;
        }
        let path = item.path();
        let Ok(meta) = fs::metadata(&path) else { continue };
        if !meta.is_file() || meta.len() > MAX_NOTE_BYTES {
            continue;
        }
        let stamp = stamp_of(&meta);
        if known.get(&name) == Some(&stamp) {
            entries.push(Entry { name, stamp, content: None });
            continue;
        }
        // A file that is not UTF-8 is not a note Float can edit, so it is left alone.
        let Ok(content) = fs::read_to_string(&path) else { continue };
        entries.push(Entry { name, stamp, content: Some(content) });
    }
    Ok(entries)
}

/// Writes only while the file still has the `expected` stamp, where None means it must not
/// exist. The text goes to a temp file that is renamed over the target, so a reader never
/// sees half a note.
pub fn write(dir: &Path, name: &str, content: &str, expected: Option<Stamp>) -> Result<WriteOutcome, String> {
    let path = note_path(dir, name)?;
    let on_disk = current(&path)?;
    if on_disk.as_ref().map(|text| text.stamp) != expected {
        return Ok(WriteOutcome { ok: false, stamp: None, disk: on_disk });
    }

    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let temp = dir.join(format!(".{name}.{}-{seq}.tmp", std::process::id()));
    let written = (|| -> std::io::Result<Stamp> {
        let mut file = fs::File::create(&temp)?;
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
        if let Ok(meta) = fs::metadata(&path) {
            let _ = fs::set_permissions(&temp, meta.permissions());
        }
        // Stamped before the rename so the stamp is of exactly what we wrote, even if
        // another program replaces the file a moment later.
        let stamp = stamp_of(&file.metadata()?);
        fs::rename(&temp, &path)?;
        Ok(stamp)
    })();

    match written {
        Ok(stamp) => Ok(WriteOutcome { ok: true, stamp: Some(stamp), disk: None }),
        Err(err) => {
            let _ = fs::remove_file(&temp);
            Err(err.to_string())
        }
    }
}

pub fn rename(dir: &Path, from: &str, to: &str) -> Result<Stamp, String> {
    let source = note_path(dir, from)?;
    let target = note_path(dir, to)?;
    let meta = fs::metadata(&source).map_err(|e| format!("{from}: {e}"))?;
    if target.exists() {
        // On a case-insensitive volume "today.md" and "Today.md" are one file, and
        // renaming between them is a legitimate change of case.
        let same_file = fs::canonicalize(&source).ok() == fs::canonicalize(&target).ok();
        if !same_file {
            return Err(format!("{to} already exists"));
        }
    }
    fs::rename(&source, &target).map_err(|e| e.to_string())?;
    Ok(stamp_of(&meta))
}

pub fn trash(dir: &Path, name: &str) -> Result<(), String> {
    let path = note_path(dir, name)?;
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        let mut context = trash::TrashContext::default();
        // The default asks Finder over AppleScript, which makes macOS prompt the user
        // to let Float control Finder.
        context.set_delete_method(DeleteMethod::NsFileManager);
        context.delete(&path).map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        trash::delete(&path).map_err(|e| e.to_string())
    }
}

#[tauri::command(async)]
pub fn scan_notes(dir: String, known: HashMap<String, Stamp>) -> Result<Vec<Entry>, String> {
    scan(Path::new(&dir), &known)
}

#[tauri::command(async)]
pub fn write_note(dir: String, name: String, content: String, expected: Option<Stamp>) -> Result<WriteOutcome, String> {
    write(Path::new(&dir), &name, &content, expected)
}

#[tauri::command(async)]
pub fn rename_note(dir: String, from: String, to: String) -> Result<Stamp, String> {
    rename(Path::new(&dir), &from, &to)
}

#[tauri::command(async)]
pub fn trash_note(dir: String, name: String) -> Result<(), String> {
    trash(Path::new(&dir), &name)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            static SEQ: AtomicU64 = AtomicU64::new(0);
            let unique = format!("float-notes-test-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed));
            let path = std::env::temp_dir().join(unique);
            fs::create_dir_all(&path).unwrap();
            TempDir(fs::canonicalize(path).unwrap())
        }

        fn names(&self) -> Vec<String> {
            let mut names: Vec<String> =
                fs::read_dir(&self.0).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
            names.sort();
            names
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn created(dir: &TempDir, name: &str, content: &str) -> Stamp {
        let outcome = write(&dir.0, name, content, None).unwrap();
        assert!(outcome.ok, "creating {name} should succeed");
        outcome.stamp.unwrap()
    }

    #[test]
    fn write_succeeds_when_the_stamp_matches() {
        let dir = TempDir::new();
        let first = created(&dir, "a.md", "one");
        let outcome = write(&dir.0, "a.md", "one two", Some(first)).unwrap();
        assert!(outcome.ok);
        assert_eq!(fs::read_to_string(dir.0.join("a.md")).unwrap(), "one two");
        assert_eq!(outcome.stamp.unwrap(), stamp_of(&fs::metadata(dir.0.join("a.md")).unwrap()));
        assert_eq!(dir.names(), ["a.md"], "no temp file is left behind");
    }

    #[test]
    fn write_with_a_stale_stamp_returns_the_disk_text_and_writes_nothing() {
        let dir = TempDir::new();
        let stale = created(&dir, "a.md", "one");
        fs::write(dir.0.join("a.md"), "edited elsewhere").unwrap();

        let outcome = write(&dir.0, "a.md", "mine", Some(stale)).unwrap();
        assert!(!outcome.ok);
        let disk = outcome.disk.unwrap();
        assert_eq!(disk.content, "edited elsewhere");
        assert_eq!(disk.stamp, stamp_of(&fs::metadata(dir.0.join("a.md")).unwrap()));
        assert_eq!(fs::read_to_string(dir.0.join("a.md")).unwrap(), "edited elsewhere");
    }

    #[test]
    fn write_expecting_a_file_that_is_gone_reports_it_missing() {
        let dir = TempDir::new();
        let stamp = created(&dir, "a.md", "one");
        fs::remove_file(dir.0.join("a.md")).unwrap();
        let outcome = write(&dir.0, "a.md", "mine", Some(stamp)).unwrap();
        assert!(!outcome.ok);
        assert!(outcome.disk.is_none());
        assert!(dir.names().is_empty());
    }

    #[test]
    fn create_fails_when_the_file_exists() {
        let dir = TempDir::new();
        created(&dir, "a.md", "original");
        let outcome = write(&dir.0, "a.md", "replacement", None).unwrap();
        assert!(!outcome.ok);
        assert_eq!(outcome.disk.unwrap().content, "original");
        assert_eq!(fs::read_to_string(dir.0.join("a.md")).unwrap(), "original");
    }

    #[test]
    fn names_are_validated() {
        let dir = TempDir::new();
        for bad in ["", "a", "a.txt", ".md", ".hidden.md", "../a.md", "sub/a.md", "sub\\a.md", "/etc/a.md"] {
            assert!(write(&dir.0, bad, "x", None).is_err(), "{bad:?} should be rejected by write");
            assert!(rename(&dir.0, bad, "ok.md").is_err(), "{bad:?} should be rejected as a rename source");
            assert!(trash(&dir.0, bad).is_err(), "{bad:?} should be rejected by trash");
        }
        created(&dir, "ok.md", "x");
        assert!(rename(&dir.0, "ok.md", "../escape.md").is_err());
        assert!(write(&dir.0, "Upper.MD", "x", None).unwrap().ok);
        assert!(write(&dir.0, "日本語.md", "x", None).unwrap().ok);
        assert!(write(Path::new("relative"), "a.md", "x", None).is_err());
        assert_eq!(dir.names(), ["Upper.MD", "ok.md", "日本語.md"]);
    }

    #[test]
    fn scan_lists_only_top_level_readable_markdown() {
        let dir = TempDir::new();
        created(&dir, "note.md", "hello");
        fs::write(dir.0.join(".hidden.md"), "x").unwrap();
        fs::write(dir.0.join("readme.txt"), "x").unwrap();
        fs::write(dir.0.join("huge.md"), vec![b'a'; MAX_NOTE_BYTES as usize + 1]).unwrap();
        fs::write(dir.0.join("binary.md"), [0xff, 0xfe, 0x00]).unwrap();
        fs::create_dir(dir.0.join("folder.md")).unwrap();
        fs::create_dir(dir.0.join("sub")).unwrap();
        fs::write(dir.0.join("sub").join("nested.md"), "x").unwrap();

        let entries = scan(&dir.0, &HashMap::new()).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].name, "note.md");
        assert_eq!(entries[0].content.as_deref(), Some("hello"));
    }

    #[test]
    fn scan_reads_only_files_whose_stamp_is_new_or_changed() {
        let dir = TempDir::new();
        let a = created(&dir, "a.md", "one");
        let b = created(&dir, "b.md", "two");
        fs::write(dir.0.join("b.md"), "two, edited").unwrap();
        created(&dir, "c.md", "three");

        let known = HashMap::from([("a.md".to_string(), a), ("b.md".to_string(), b)]);
        let mut entries = scan(&dir.0, &known).unwrap();
        entries.sort_by(|x, y| x.name.cmp(&y.name));
        let contents: Vec<Option<&str>> = entries.iter().map(|e| e.content.as_deref()).collect();
        assert_eq!(contents, [None, Some("two, edited"), Some("three")]);
        assert_eq!(entries[0].stamp, a);
    }

    #[test]
    fn rename_moves_the_file_and_refuses_to_overwrite() {
        let dir = TempDir::new();
        let stamp = created(&dir, "a.md", "one");
        created(&dir, "b.md", "two");

        assert!(rename(&dir.0, "a.md", "b.md").is_err());
        assert_eq!(fs::read_to_string(dir.0.join("b.md")).unwrap(), "two");
        assert_eq!(fs::read_to_string(dir.0.join("a.md")).unwrap(), "one");

        assert_eq!(rename(&dir.0, "a.md", "c.md").unwrap(), stamp);
        assert_eq!(dir.names(), ["b.md", "c.md"]);
        assert!(rename(&dir.0, "missing.md", "d.md").is_err());
    }

    #[test]
    fn rename_allows_changing_only_the_case() {
        let dir = TempDir::new();
        created(&dir, "today.md", "one");
        rename(&dir.0, "today.md", "Today.md").unwrap();
        assert_eq!(dir.names(), ["Today.md"]);
    }
}
