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

/// Why a file named like a note is not one Float can hold.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Skipped {
    TooLarge,
    Unreadable,
}

#[derive(Debug, Serialize)]
pub struct Entry {
    name: String,
    stamp: Stamp,
    /// None when the stamp equals the one the caller already knows, or when the file was skipped.
    content: Option<String>,
    /// Set when the file exists but was not read, so the caller can tell it from a deleted one.
    #[serde(skip_serializing_if = "Option::is_none")]
    skipped: Option<Skipped>,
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

fn current_stamp(path: &Path) -> Result<Option<Stamp>, String> {
    match fs::metadata(path) {
        Ok(meta) => Ok(Some(stamp_of(&meta))),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.to_string()),
    }
}

/// `known` holds the stamp the caller last saw for each file it tracks, or None for a file it
/// tracks but has not read yet. The size limit keeps huge foreign files out; it never applies to
/// a tracked file, so a note that grows past it in Float stays readable.
pub fn scan(dir: &Path, known: &HashMap<String, Option<Stamp>>) -> Result<Vec<Entry>, String> {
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
        let Ok(meta) = fs::metadata(&path) else {
            // A link whose target is gone or offline still holds its name.
            if let Ok(link) = fs::symlink_metadata(&path) {
                entries.push(Entry { name, stamp: stamp_of(&link), content: None, skipped: Some(Skipped::Unreadable) });
            }
            continue;
        };
        let stamp = stamp_of(&meta);
        let tracked = known.get(&name);
        let skipped = if !meta.is_file() {
            Some(Skipped::Unreadable)
        } else if tracked.is_none() && meta.len() > MAX_NOTE_BYTES {
            Some(Skipped::TooLarge)
        } else {
            None
        };
        if skipped.is_some() || tracked == Some(&Some(stamp)) {
            entries.push(Entry { name, stamp, content: None, skipped });
            continue;
        }
        // A file that is not UTF-8 is not a note Float can edit. It is reported, not read.
        let content = fs::read_to_string(&path).ok();
        let skipped = content.is_none().then_some(Skipped::Unreadable);
        entries.push(Entry { name, stamp, content, skipped });
    }
    Ok(entries)
}

/// Copies what a temp-file-and-rename save would otherwise drop: extended attributes (Finder
/// tags and comments), the ACL and the creation date.
#[cfg(target_os = "macos")]
fn keep_metadata(from: &Path, to: &Path, to_file: &fs::File, meta: &fs::Metadata) {
    use std::ffi::{CString, c_char, c_int, c_void};
    use std::os::macos::fs::FileTimesExt;
    use std::os::unix::ffi::OsStrExt;

    unsafe extern "C" {
        fn copyfile(from: *const c_char, to: *const c_char, state: *mut c_void, flags: u32) -> c_int;
    }
    const COPYFILE_ACL: u32 = 1 << 0;
    const COPYFILE_XATTR: u32 = 1 << 2;

    if let (Ok(from), Ok(to)) = (CString::new(from.as_os_str().as_bytes()), CString::new(to.as_os_str().as_bytes())) {
        // SAFETY: both paths are NUL-terminated and live through the call, and copyfile(3) accepts a null state.
        unsafe { copyfile(from.as_ptr(), to.as_ptr(), std::ptr::null_mut(), COPYFILE_ACL | COPYFILE_XATTR) };
    }
    if let Ok(created) = meta.created() {
        let _ = to_file.set_times(fs::FileTimes::new().set_created(created));
    }
}

#[cfg(not(target_os = "macos"))]
fn keep_metadata(_from: &Path, _to: &Path, _to_file: &fs::File, _meta: &fs::Metadata) {}

/// Writes only while the file still has the `expected` stamp, where None means it must not
/// exist. The text goes to a temp file that is renamed over the target, so a reader never
/// sees half a note. A note that is a symlink is written through to the file it points at.
pub fn write(dir: &Path, name: &str, content: &str, expected: Option<Stamp>) -> Result<WriteOutcome, String> {
    let path = note_path(dir, name)?;
    let on_disk = current_stamp(&path)?;
    if on_disk != expected {
        let disk = match on_disk.map(|stamp| (stamp, fs::read_to_string(&path))) {
            None => None,
            Some((stamp, Ok(content))) => Some(DiskText { content, stamp }),
            // The name is held by something that is not a note, so a new note has to take another.
            Some((_, Err(_))) if expected.is_none() => None,
            Some((_, Err(err))) => return Err(format!("{name}: {err}")),
        };
        return Ok(WriteOutcome { ok: false, stamp: None, disk });
    }

    let is_link = fs::symlink_metadata(&path).is_ok_and(|meta| meta.file_type().is_symlink());
    let target = if is_link {
        match fs::canonicalize(&path) {
            Ok(target) => target,
            // A link to nowhere holds the name, so a new note has to take another.
            Err(_) if expected.is_none() => return Ok(WriteOutcome { ok: false, stamp: None, disk: None }),
            Err(err) => return Err(format!("{name}: {err}")),
        }
    } else {
        path
    };
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    // The temp name leaves the note's name out, so a note whose name is near the length limit can still be saved.
    let temp = target.with_file_name(format!(".float-{}-{seq}.tmp", std::process::id()));
    let written = (|| -> std::io::Result<Stamp> {
        let mut file = fs::File::create(&temp)?;
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
        if let Ok(meta) = fs::metadata(&target) {
            let _ = fs::set_permissions(&temp, meta.permissions());
            keep_metadata(&target, &temp, &file, &meta);
        }
        // Stamped before the rename so the stamp is of exactly what we wrote, even if
        // another program replaces the file a moment later.
        let stamp = stamp_of(&file.metadata()?);
        fs::rename(&temp, &target)?;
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

/// Renames only while the file still has the `expected` stamp, so a version the caller has not
/// read is never moved out from under the next scan.
pub fn rename(dir: &Path, from: &str, to: &str, expected: Stamp) -> Result<(), String> {
    let source = note_path(dir, from)?;
    let target = note_path(dir, to)?;
    let meta = fs::metadata(&source).map_err(|e| format!("{from}: {e}"))?;
    if stamp_of(&meta) != expected {
        return Err(format!("{from} changed on disk"));
    }
    if target.exists() {
        // On a case-insensitive volume "today.md" and "Today.md" are one file, and
        // renaming between them is a legitimate change of case.
        let same_file = fs::canonicalize(&source).ok() == fs::canonicalize(&target).ok();
        if !same_file {
            return Err(format!("{to} already exists"));
        }
    }
    fs::rename(&source, &target).map_err(|e| e.to_string())
}

/// Moves the file to the Trash only while it still has the `expected` stamp, so a version the
/// caller has not read is never thrown away. A file that is already gone is not an error.
pub fn trash(dir: &Path, name: &str, expected: Stamp) -> Result<(), String> {
    let path = note_path(dir, name)?;
    match current_stamp(&path)? {
        None => return Ok(()),
        Some(stamp) if stamp != expected => return Err(format!("{name} changed on disk")),
        Some(_) => {}
    }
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
pub fn scan_notes(dir: String, known: HashMap<String, Option<Stamp>>) -> Result<Vec<Entry>, String> {
    scan(Path::new(&dir), &known)
}

#[tauri::command(async)]
pub fn write_note(dir: String, name: String, content: String, expected: Option<Stamp>) -> Result<WriteOutcome, String> {
    write(Path::new(&dir), &name, &content, expected)
}

#[tauri::command(async)]
pub fn rename_note(dir: String, from: String, to: String, expected: Stamp) -> Result<(), String> {
    rename(Path::new(&dir), &from, &to, expected)
}

#[tauri::command(async)]
pub fn trash_note(dir: String, name: String, expected: Stamp) -> Result<(), String> {
    trash(Path::new(&dir), &name, expected)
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

    const ANY: Stamp = Stamp { mtime_ms: 0, size: 0 };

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
            assert!(rename(&dir.0, bad, "ok.md", ANY).is_err(), "{bad:?} should be rejected as a rename source");
            assert!(trash(&dir.0, bad, ANY).is_err(), "{bad:?} should be rejected by trash");
        }
        let ok = created(&dir, "ok.md", "x");
        assert!(rename(&dir.0, "ok.md", "../escape.md", ok).is_err());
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

        let mut entries = scan(&dir.0, &HashMap::new()).unwrap();
        entries.sort_by(|x, y| x.name.cmp(&y.name));
        let seen: Vec<(&str, Option<&str>, Option<Skipped>)> =
            entries.iter().map(|e| (e.name.as_str(), e.content.as_deref(), e.skipped)).collect();
        assert_eq!(
            seen,
            [
                ("binary.md", None, Some(Skipped::Unreadable)),
                ("folder.md", None, Some(Skipped::Unreadable)),
                ("huge.md", None, Some(Skipped::TooLarge)),
                ("note.md", Some("hello"), None),
            ]
        );
    }

    #[test]
    fn scan_reads_a_tracked_file_whatever_its_size() {
        let dir = TempDir::new();
        let big = "a".repeat(MAX_NOTE_BYTES as usize + 1);
        let stamp = created(&dir, "big.md", &big);

        for tracked in [None, Some(Stamp { mtime_ms: 1, size: 1 })] {
            let entries = scan(&dir.0, &HashMap::from([("big.md".to_string(), tracked)])).unwrap();
            assert_eq!(entries[0].content.as_deref(), Some(big.as_str()));
            assert_eq!(entries[0].skipped, None);
        }
        let entries = scan(&dir.0, &HashMap::from([("big.md".to_string(), Some(stamp))])).unwrap();
        assert_eq!((entries[0].content.as_deref(), entries[0].skipped), (None, None));
    }

    #[test]
    fn creating_over_a_name_held_by_something_unreadable_reports_it_taken() {
        let dir = TempDir::new();
        fs::write(dir.0.join("binary.md"), [0xff, 0xfe, 0x00]).unwrap();
        fs::create_dir(dir.0.join("folder.md")).unwrap();
        for name in ["binary.md", "folder.md"] {
            let outcome = write(&dir.0, name, "mine", None).unwrap();
            assert!(!outcome.ok && outcome.disk.is_none(), "{name} should be reported as taken");
        }
        assert_eq!(fs::read(dir.0.join("binary.md")).unwrap(), [0xff, 0xfe, 0x00]);
    }

    #[test]
    fn saving_over_a_file_that_turned_unreadable_fails_and_leaves_it() {
        let dir = TempDir::new();
        let stale = created(&dir, "a.md", "one");
        fs::write(dir.0.join("a.md"), [0xff, 0xfe, 0x00]).unwrap();
        assert!(write(&dir.0, "a.md", "mine", Some(stale)).is_err());
        assert_eq!(fs::read(dir.0.join("a.md")).unwrap(), [0xff, 0xfe, 0x00]);
    }

    #[test]
    fn a_note_with_the_longest_possible_name_can_be_saved() {
        let dir = TempDir::new();
        let name = format!("{}.md", "n".repeat(252));
        let first = created(&dir, &name, "one");
        assert!(write(&dir.0, &name, "one two", Some(first)).unwrap().ok);
        assert_eq!(fs::read_to_string(dir.0.join(&name)).unwrap(), "one two");
    }

    #[cfg(unix)]
    #[test]
    fn saving_a_symlinked_note_writes_the_linked_file_and_keeps_the_link() {
        let dir = TempDir::new();
        let elsewhere = TempDir::new();
        let real = elsewhere.0.join("TODO.md");
        fs::write(&real, "orig").unwrap();
        let link = dir.0.join("TODO.md");
        std::os::unix::fs::symlink(&real, &link).unwrap();

        let entries = scan(&dir.0, &HashMap::new()).unwrap();
        let outcome = write(&dir.0, "TODO.md", "edited in float", Some(entries[0].stamp)).unwrap();
        assert!(outcome.ok);
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        assert_eq!(fs::read_to_string(&real).unwrap(), "edited in float");
        assert_eq!(outcome.stamp.unwrap(), stamp_of(&fs::metadata(&link).unwrap()));
        assert_eq!(elsewhere.names(), ["TODO.md"], "no temp file is left beside the linked file");
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_nowhere_holds_its_name_without_breaking_new_notes() {
        let dir = TempDir::new();
        std::os::unix::fs::symlink(dir.0.join("gone").join("Untitled.md"), dir.0.join("Untitled.md")).unwrap();

        let entries = scan(&dir.0, &HashMap::new()).unwrap();
        let seen: Vec<_> = entries.iter().map(|e| (e.name.as_str(), e.content.as_deref(), e.skipped)).collect();
        assert_eq!(seen, [("Untitled.md", None, Some(Skipped::Unreadable))]);

        let outcome = write(&dir.0, "Untitled.md", "mine", None).unwrap();
        assert!(!outcome.ok && outcome.disk.is_none(), "the name should be reported as taken");
        assert!(write(&dir.0, "Untitled 2.md", "mine", None).unwrap().ok);
        assert_eq!(dir.names(), ["Untitled 2.md", "Untitled.md"]);
    }

    #[test]
    fn trash_refuses_a_version_the_caller_has_not_read() {
        let dir = TempDir::new();
        let stale = created(&dir, "a.md", "one");
        fs::write(dir.0.join("a.md"), "edited elsewhere").unwrap();
        assert!(trash(&dir.0, "a.md", stale).is_err());
        assert_eq!(fs::read_to_string(dir.0.join("a.md")).unwrap(), "edited elsewhere");
        assert_eq!(trash(&dir.0, "gone.md", stale), Ok(()), "a file that is already gone needs no trashing");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn saving_keeps_finder_tags_and_the_creation_date() {
        let dir = TempDir::new();
        let stamp = created(&dir, "a.md", "one");
        let path = dir.0.join("a.md");
        let xattr = |args: &[&str]| std::process::Command::new("/usr/bin/xattr").args(args).arg(&path).output().unwrap();
        assert!(xattr(&["-w", "com.example.tag", "kept"]).status.success());
        let long_ago = UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
        {
            use std::os::macos::fs::FileTimesExt;
            let file = fs::File::options().write(true).open(&path).unwrap();
            file.set_times(fs::FileTimes::new().set_created(long_ago).set_modified(fs::metadata(&path).unwrap().modified().unwrap()))
                .unwrap();
        }
        let stamp = Stamp { mtime_ms: stamp_of(&fs::metadata(&path).unwrap()).mtime_ms, ..stamp };

        assert!(write(&dir.0, "a.md", "one two", Some(stamp)).unwrap().ok);
        assert_eq!(String::from_utf8_lossy(&xattr(&["-p", "com.example.tag"]).stdout).trim(), "kept");
        assert_eq!(fs::metadata(&path).unwrap().created().unwrap(), long_ago);
    }

    #[test]
    fn scan_reads_only_files_whose_stamp_is_new_or_changed() {
        let dir = TempDir::new();
        let a = created(&dir, "a.md", "one");
        let b = created(&dir, "b.md", "two");
        fs::write(dir.0.join("b.md"), "two, edited").unwrap();
        created(&dir, "c.md", "three");

        let known = HashMap::from([("a.md".to_string(), Some(a)), ("b.md".to_string(), Some(b))]);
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

        assert!(rename(&dir.0, "a.md", "b.md", stamp).is_err());
        assert_eq!(fs::read_to_string(dir.0.join("b.md")).unwrap(), "two");
        assert_eq!(fs::read_to_string(dir.0.join("a.md")).unwrap(), "one");

        rename(&dir.0, "a.md", "c.md", stamp).unwrap();
        assert_eq!(dir.names(), ["b.md", "c.md"]);
        assert_eq!(stamp_of(&fs::metadata(dir.0.join("c.md")).unwrap()), stamp, "a rename leaves the stamp alone");
        assert!(rename(&dir.0, "missing.md", "d.md", stamp).is_err());
    }

    #[test]
    fn rename_refuses_a_version_the_caller_has_not_read() {
        let dir = TempDir::new();
        let stale = created(&dir, "a.md", "one");
        fs::write(dir.0.join("a.md"), "edited elsewhere").unwrap();
        assert!(rename(&dir.0, "a.md", "b.md", stale).is_err());
        assert_eq!(dir.names(), ["a.md"]);
    }

    #[test]
    fn rename_allows_changing_only_the_case() {
        let dir = TempDir::new();
        let stamp = created(&dir, "today.md", "one");
        rename(&dir.0, "today.md", "Today.md", stamp).unwrap();
        assert_eq!(dir.names(), ["Today.md"]);
    }
}
