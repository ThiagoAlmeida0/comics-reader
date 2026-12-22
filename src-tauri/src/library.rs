//! Leitura dos arquivos CBR/CBZ, varredura das pastas e estado salvo.
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};

pub type Result<T> = std::result::Result<T, String>;
fn err<E: std::fmt::Display>(e: E) -> String { e.to_string() }

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct Progress { pub page: u32, pub total: u32, pub at: u64 }

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
pub struct State {
    pub sources: Vec<String>,
    pub favs: BTreeSet<String>,
    pub fav_pages: BTreeSet<(String, u32)>,
    pub progress: BTreeMap<String, Progress>,
    pub added: BTreeMap<String, u64>,
    pub prefs: serde_json::Value,
}

impl State {
    pub fn load(file: &Path) -> State {
        match std::fs::read(file) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|_| {
                // Não sobrescreve um arquivo corrompido sem guardar uma cópia.
                let _ = std::fs::copy(file, file.with_extension("corrompido.json"));
                State::default()
            }),
            Err(_) => State::default(),
        }
    }
    pub fn save(&self, file: &Path) -> Result<()> {
        let tmp = file.with_extension("tmp");
        std::fs::write(&tmp, serde_json::to_vec(self).map_err(err)?).map_err(err)?;
        std::fs::rename(&tmp, file).map_err(err)
    }
}

pub fn id_of(path: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in path.bytes() { h = (h ^ b as u64).wrapping_mul(0x100000001b3); }
    format!("{h:016x}")
}

fn extension(name: &str) -> String {
    name.rsplit('.').next().unwrap_or("").to_ascii_lowercase()
}
fn is_comic(p: &Path) -> bool {
    matches!(extension(&p.to_string_lossy()).as_str(), "cbr" | "cbz" | "rar" | "zip")
}
fn is_page(name: &str) -> bool {
    !name.contains("__MACOSX")
        && matches!(extension(name).as_str(), "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" | "avif")
}
pub fn mime(name: &str) -> &'static str {
    match extension(name).as_str() {
        "png" => "image/png", "webp" => "image/webp", "gif" => "image/gif",
        "bmp" => "image/bmp", "avif" => "image/avif", _ => "image/jpeg",
    }
}

/// Ordem "natural": pag2 vem antes de pag10.
pub fn natural_key(name: &str) -> Vec<(u8, u128, String)> {
    let mut out = Vec::new();
    let mut chars = name.chars().peekable();
    while let Some(&c) = chars.peek() {
        let digit = c.is_ascii_digit();
        let mut part = String::new();
        while let Some(&d) = chars.peek() {
            if d.is_ascii_digit() != digit { break; }
            part.extend(d.to_lowercase());
            chars.next();
        }
        if digit { out.push((0, part.parse().unwrap_or(u128::MAX), String::new())); }
        else { out.push((1, 0, part)); }
    }
    out
}

/// Detecta pelo conteúdo: muito ".cbr" é na verdade um ZIP renomeado.
fn is_zip(path: &Path) -> Result<bool> {
    let mut magic = [0u8; 2];
    File::open(path).and_then(|mut f| f.read_exact(&mut magic)).map_err(err)?;
    Ok(&magic == b"PK")
}

pub fn list_pages(path: &Path) -> Result<Vec<String>> {
    let mut names = Vec::new();
    if is_zip(path)? {
        let zip = zip::ZipArchive::new(File::open(path).map_err(err)?).map_err(err)?;
        names.extend(zip.file_names().filter(|n| is_page(n)).map(String::from));
    } else {
        for entry in unrar::Archive::new(path).open_for_listing().map_err(err)? {
            let entry = entry.map_err(err)?;
            let name = entry.filename.to_string_lossy().into_owned();
            if entry.is_file() && is_page(&name) { names.push(name); }
        }
    }
    names.sort_by_cached_key(|n| natural_key(n));
    if names.is_empty() { return Err("nenhuma imagem dentro do arquivo".into()); }
    Ok(names)
}

/// Extrai uma única página para a memória, sem gravar nada em disco.
pub fn read_page(path: &Path, name: &str) -> Result<Vec<u8>> {
    if is_zip(path)? {
        let mut zip = zip::ZipArchive::new(File::open(path).map_err(err)?).map_err(err)?;
        let mut entry = zip.by_name(name).map_err(err)?;
        let mut data = Vec::new();
        entry.read_to_end(&mut data).map_err(err)?;
        return Ok(data);
    }
    let mut archive = unrar::Archive::new(path).open_for_processing().map_err(err)?;
    while let Some(header) = archive.read_header().map_err(err)? {
        archive = if header.entry().filename.to_string_lossy() == name {
            return header.read().map(|(data, _)| data).map_err(err);
        } else {
            header.skip().map_err(err)?
        };
    }
    Err("página não encontrada".into())
}

pub fn make_thumbnail(data: &[u8], out: &Path) -> Result<()> {
    let img = image::load_from_memory(data).map_err(err)?;
    let small = img.thumbnail(360, 540).into_rgb8();
    let tmp = out.with_extension("tmp");
    let mut file = std::io::BufWriter::new(File::create(&tmp).map_err(err)?);
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut file, 82).encode_image(&small).map_err(err)?;
    drop(file);
    std::fs::rename(&tmp, out).map_err(err)
}

#[derive(Serialize)]
pub struct Folder { pub id: String, pub name: String, pub parent: Option<String> }
#[derive(Serialize)]
pub struct Comic { pub id: String, pub path: String, pub title: String, pub folder: Option<String>, pub added: u64 }
#[derive(Serialize)]
pub struct Source { pub path: String, pub found: usize, pub ok: bool }
#[derive(Serialize, Default)]
pub struct Library { pub sources: Vec<Source>, pub folders: Vec<Folder>, pub comics: Vec<Comic> }

fn file_name(p: &Path) -> String { p.file_name().unwrap_or_default().to_string_lossy().into_owned() }

fn walk(dir: &Path, parent: Option<&str>, depth: u8, lib: &mut Library, seen: &mut HashMap<String, ()>) {
    if depth > 8 { return; }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() {
            let id = id_of(&path.to_string_lossy());
            let before = lib.comics.len();
            let slot = lib.folders.len();
            lib.folders.push(Folder { id: id.clone(), name: file_name(&path), parent: parent.map(String::from) });
            walk(&path, Some(&id), depth + 1, lib, seen);
            // Pasta sem nenhum quadrinho não aparece na biblioteca.
            if lib.comics.len() == before { lib.folders.truncate(slot); }
        } else if is_comic(&path) {
            let full = path.to_string_lossy().into_owned();
            if seen.insert(full.clone(), ()).is_some() { continue; }
            let title = path.file_stem().unwrap_or_default().to_string_lossy().replace('_', " ");
            lib.comics.push(Comic { id: id_of(&full), path: full, title, folder: parent.map(String::from), added: 0 });
        }
    }
}

pub fn scan(sources: &[String]) -> Library {
    let mut lib = Library::default();
    let mut seen = HashMap::new();
    for source in sources {
        let before = lib.comics.len();
        let root = PathBuf::from(source);
        walk(&root, None, 0, &mut lib, &mut seen);
        lib.sources.push(Source { path: source.clone(), found: lib.comics.len() - before, ok: root.is_dir() });
    }
    lib
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("hq-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    fn cbz(path: &Path, names: &[&str]) {
        let mut z = zip::ZipWriter::new(File::create(path).unwrap());
        for n in names {
            z.start_file(*n, zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(n.as_bytes()).unwrap();
        }
        z.finish().unwrap();
    }

    #[test]
    fn pages_are_sorted_naturally_and_zip_named_cbr_works() {
        let d = temp("pages");
        let f = d.join("a.cbr");
        cbz(&f, &["p10.jpg", "p2.jpg", "info.txt", "P1.jpg"]);
        assert_eq!(list_pages(&f).unwrap(), ["P1.jpg", "p2.jpg", "p10.jpg"]);
        assert_eq!(read_page(&f, "p2.jpg").unwrap(), b"p2.jpg");
    }

    #[test]
    fn scan_keeps_folders_and_loose_comics() {
        let d = temp("scan");
        std::fs::create_dir_all(d.join("Hulk")).unwrap();
        std::fs::create_dir_all(d.join("vazia")).unwrap();
        cbz(&d.join("Hulk/v1.cbz"), &["1.jpg"]);
        cbz(&d.join("solto.cbr"), &["1.jpg"]);
        let lib = scan(&[d.to_string_lossy().into_owned()]);
        assert_eq!(lib.folders.len(), 1);
        assert_eq!(lib.comics.len(), 2);
        assert_eq!(lib.comics.iter().filter(|c| c.folder.is_none()).count(), 1);
    }

    #[test]
    fn state_round_trip() {
        let f = temp("state").join("state.json");
        let mut s = State::default();
        s.fav_pages.insert(("x".into(), 3));
        s.save(&f).unwrap();
        s.save(&f).unwrap();
        assert!(State::load(&f).fav_pages.contains(&("x".into(), 3)));
    }
}
