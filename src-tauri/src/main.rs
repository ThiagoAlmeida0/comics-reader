#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod library;

use library::{Progress, Result, State};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{http, Manager};
use tauri_plugin_dialog::DialogExt;

/// Páginas já extraídas. Poucas, para gastar pouca memória.
const CACHE_PAGES: usize = 6;

struct App {
    state: Mutex<State>,
    state_file: PathBuf,
    thumbs: PathBuf,
    paths: Mutex<HashMap<String, String>>,
    names: Mutex<HashMap<String, Arc<Vec<String>>>>,
    pages: Mutex<VecDeque<((String, u32), Arc<Vec<u8>>)>>,
    // Uma extração e uma capa por vez: não sufoca computador fraco.
    extract: Mutex<()>,
    covers: Mutex<()>,
}

fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) }

impl App {
    fn path(&self, id: &str) -> Result<String> {
        self.paths.lock().unwrap().get(id).cloned().ok_or_else(|| "quadrinho não encontrado".into())
    }
    fn names(&self, path: &str) -> Result<Arc<Vec<String>>> {
        if let Some(n) = self.names.lock().unwrap().get(path) { return Ok(n.clone()); }
        let n = Arc::new(library::list_pages(Path::new(path))?);
        self.names.lock().unwrap().insert(path.into(), n.clone());
        Ok(n)
    }
    fn page(&self, id: &str, number: u32) -> Result<(&'static str, Arc<Vec<u8>>)> {
        let path = self.path(id)?;
        let names = self.names(&path)?;
        let name = names.get((number as usize).wrapping_sub(1)).ok_or("página fora do intervalo")?;
        let key = (path.clone(), number);
        let cached = || self.pages.lock().unwrap().iter().find(|(k, _)| *k == key).map(|(_, v)| v.clone());
        if let Some(data) = cached() { return Ok((library::mime(name), data)); }
        let _one = self.extract.lock().unwrap();
        if let Some(data) = cached() { return Ok((library::mime(name), data)); }
        let data = Arc::new(library::read_page(Path::new(&path), name)?);
        let mut cache = self.pages.lock().unwrap();
        cache.push_back((key, data.clone()));
        while cache.len() > CACHE_PAGES { cache.pop_front(); }
        Ok((library::mime(name), data))
    }
    fn cover(&self, id: &str) -> Result<Vec<u8>> {
        let path = self.path(id)?;
        let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
        let stamp = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
        let file = self.thumbs.join(format!("{}.jpg", library::id_of(&format!("{path}|{}|{stamp}", meta.len()))));
        if let Ok(data) = std::fs::read(&file) { return Ok(data); }
        let _one = self.covers.lock().unwrap();
        if let Ok(data) = std::fs::read(&file) { return Ok(data); }
        let names = self.names(&path)?;
        library::make_thumbnail(&library::read_page(Path::new(&path), &names[0])?, &file)?;
        std::fs::read(&file).map_err(|e| e.to_string())
    }
    fn change(&self, f: impl FnOnce(&mut State)) -> Result<()> {
        let mut state = self.state.lock().unwrap();
        f(&mut state);
        state.save(&self.state_file)
    }
}

#[derive(serde::Serialize)]
struct Snapshot {
    #[serde(flatten)]
    library: library::Library,
    favs: Vec<String>,
    fav_pages: Vec<(String, u32)>,
    progress: HashMap<String, Progress>,
    prefs: serde_json::Value,
}

#[tauri::command(async)]
fn load_library(app: tauri::State<App>) -> Result<Snapshot> {
    let sources = app.state.lock().unwrap().sources.clone();
    let mut lib = library::scan(&sources);
    *app.paths.lock().unwrap() = lib.comics.iter().map(|c| (c.id.clone(), c.path.clone())).collect();
    app.names.lock().unwrap().clear();
    app.pages.lock().unwrap().clear();
    let time = now();
    app.change(|s| {
        for c in lib.comics.iter_mut() { c.added = *s.added.entry(c.path.clone()).or_insert(time); }
    })?;
    let s = app.state.lock().unwrap();
    let ids = |p: &String| library::id_of(p);
    Ok(Snapshot {
        favs: s.favs.iter().map(ids).collect(),
        fav_pages: s.fav_pages.iter().map(|(p, n)| (ids(p), *n)).collect(),
        progress: s.progress.iter().map(|(p, v)| (ids(p), v.clone())).collect(),
        prefs: s.prefs.clone(),
        library: lib,
    })
}

#[tauri::command(async)]
fn add_source(handle: tauri::AppHandle, app: tauri::State<App>) -> Result<bool> {
    let Some(folder) = handle.dialog().file().blocking_pick_folder() else { return Ok(false) };
    let folder = folder.into_path().map_err(|e| e.to_string())?.to_string_lossy().into_owned();
    app.change(|s| if !s.sources.contains(&folder) { s.sources.push(folder) })?;
    Ok(true)
}

#[tauri::command(async)]
fn remove_source(app: tauri::State<App>, path: String) -> Result<()> {
    app.change(|s| s.sources.retain(|x| *x != path))
}

#[tauri::command(async)]
fn open_comic(app: tauri::State<App>, id: String) -> Result<usize> {
    Ok(app.names(&app.path(&id)?)?.len())
}

#[tauri::command(async)]
fn save_progress(app: tauri::State<App>, id: String, page: u32, total: u32) -> Result<()> {
    let path = app.path(&id)?;
    app.change(|s| { s.progress.insert(path, Progress { page, total, at: now() }); })
}

#[tauri::command(async)]
fn set_favorite(app: tauri::State<App>, id: String, page: Option<u32>, on: bool) -> Result<()> {
    let path = app.path(&id)?;
    app.change(|s| match page {
        Some(n) if on => { s.fav_pages.insert((path, n)); }
        Some(n) => { s.fav_pages.remove(&(path, n)); }
        None if on => { s.favs.insert(path); }
        None => { s.favs.remove(&path); }
    })
}

#[tauri::command(async)]
fn save_prefs(app: tauri::State<App>, prefs: serde_json::Value) -> Result<()> {
    app.change(|s| s.prefs = prefs)
}

#[tauri::command]
fn set_fullscreen(window: tauri::WebviewWindow, on: bool) -> Result<()> {
    window.set_fullscreen(on).map_err(|e| e.to_string())
}

/// hq://localhost/cover/{id}  e  hq://localhost/page/{id}/{numero}
fn serve(app: &App, uri_path: &str) -> Result<(&'static str, Vec<u8>)> {
    let parts: Vec<&str> = uri_path.trim_start_matches('/').split('/').collect();
    match parts.as_slice() {
        ["cover", id] => Ok(("image/jpeg", app.cover(id)?)),
        ["page", id, n] => {
            let (mime, data) = app.page(id, n.parse().map_err(|_| "número inválido")?)?;
            Ok((mime, data.to_vec()))
        }
        _ => Err("endereço desconhecido".into()),
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data = app.path().app_data_dir()?;
            let thumbs = app.path().app_cache_dir()?.join("capas");
            std::fs::create_dir_all(&data)?;
            std::fs::create_dir_all(&thumbs)?;
            let state_file = data.join("state.json");
            app.manage(App {
                state: Mutex::new(State::load(&state_file)),
                state_file,
                thumbs,
                paths: Default::default(),
                names: Default::default(),
                pages: Default::default(),
                extract: Default::default(),
                covers: Default::default(),
            });
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("hq", |ctx, request, responder| {
            let handle = ctx.app_handle().clone();
            let path = request.uri().path().to_string();
            tauri::async_runtime::spawn_blocking(move || {
                let response = match serve(&handle.state::<App>(), &path) {
                    Ok((mime, body)) => http::Response::builder().header("Content-Type", mime).body(body),
                    Err(e) => http::Response::builder().status(404).body(e.into_bytes()),
                };
                responder.respond(response.expect("resposta válida"));
            });
        })
        .invoke_handler(tauri::generate_handler![
            load_library, add_source, remove_source, open_comic, save_progress, set_favorite, save_prefs, set_fullscreen
        ])
        .run(tauri::generate_context!())
        .expect("erro ao iniciar o app");
}
