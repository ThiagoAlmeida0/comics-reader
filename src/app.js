'use strict';
const { invoke, convertFileSrc } = window.__TAURI__.core;
const BASE = convertFileSrc('x', 'hq').slice(0, -1);
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const coverUrl = (id) => `${BASE}cover/${id}`;
const pageUrl = (id, n) => `${BASE}page/${id}/${n}`;
const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });

let lib = { sources: [], folders: [], comics: [] };
let favs = new Set(), favPages = new Set(), progress = {};
let prefs = { fit: 'height', layout: 'one', manga: false, sort: 'az' };
let screen = 'library', folder = null;
let reader = null; // { comic, page, total }

function toast(msg) {
  $('#toast').textContent = msg;
  $('#toast').hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => ($('#toast').hidden = true), 5000);
}
const call = (cmd, args) => invoke(cmd, args).catch((e) => { toast(`Erro: ${e}`); throw e; });

async function reload() {
  const s = await call('load_library');
  lib = s;
  favs = new Set(s.favs);
  favPages = new Set(s.fav_pages.map(([id, n]) => `${id}:${n}`));
  progress = s.progress;
  prefs = { ...prefs, ...(s.prefs || {}) };
  $('#sort').value = prefs.sort;
  render();
}
const savePrefs = () => call('save_prefs', { prefs });

/* ---------- Biblioteca ---------- */
const byId = (id) => lib.comics.find((c) => c.id === id);
const childFolders = (id) => lib.folders.filter((f) => f.parent === id);
const comicsIn = (id) => lib.comics.filter((c) => c.folder === id);
const deepComics = (id) => [...comicsIn(id), ...childFolders(id).flatMap((f) => deepComics(f.id))];
const ratio = (c) => { const p = progress[c.id]; return p ? p.page / p.total : 0; };

function matches(c) {
  const q = $('#search').value.trim().toLowerCase();
  const f = $('#filter').value, r = ratio(c);
  if (q && !c.title.toLowerCase().includes(q)) return false;
  return f === 'all' || (f === 'unread' && r === 0) || (f === 'reading' && r > 0 && r < 1) || (f === 'read' && r >= 1) || (f === 'fav' && favs.has(c.id));
}
const sorters = {
  az: (a, b) => collator.compare(a.title, b.title),
  za: (a, b) => collator.compare(b.title, a.title),
  new: (a, b) => b.added - a.added || collator.compare(a.title, b.title),
  progress: (a, b) => ratio(b) - ratio(a) || collator.compare(a.title, b.title),
};

function comicCard(c) {
  const p = progress[c.id], fav = favs.has(c.id);
  let sub = 'Não lida';
  if (p) sub = screen === 'recent' ? `${new Date(p.at * 1000).toLocaleDateString('pt-BR')} · pág. ${p.page} de ${p.total}` : p.page >= p.total ? 'Lida' : `${Math.round(ratio(c) * 100)}% lido`;
  return `<div class="card"><button class="cover" data-open="${c.id}" aria-label="Abrir ${esc(c.title)}"><img loading="lazy" decoding="async" alt="" src="${coverUrl(c.id)}">${p ? `<span class="bar-progress" style="width:${ratio(c) * 100}%"></span>` : ''}</button>
    <div class="meta"><div><strong>${esc(c.title)}</strong><small>${sub}</small></div>
    <button data-fav="${c.id}" class="${fav ? 'star-on' : ''}" aria-label="${fav ? 'Desfavoritar' : 'Favoritar'}">${fav ? '★' : '☆'}</button></div></div>`;
}
function folderCard(f) {
  const inside = deepComics(f.id).sort(sorters.az);
  return `<div class="card"><button class="cover folder" data-folder="${f.id}" aria-label="Abrir pasta ${esc(f.name)}"><img loading="lazy" decoding="async" alt="" src="${coverUrl(inside[0].id)}"><span class="badge">Pasta · ${inside.length} HQ${inside.length > 1 ? 's' : ''}</span></button>
    <div class="meta"><div><strong>${esc(f.name)}</strong></div></div></div>`;
}
const grid = (cards) => (cards.length ? `<div class="grid">${cards.join('')}</div>` : '<p class="hint">Nada por aqui.</p>');

function render() {
  const current = lib.folders.find((f) => f.id === folder);
  if (!current) folder = null;
  const titles = { library: current ? current.name : 'Biblioteca', recent: 'Lendo recentemente', favorites: 'Favoritos', sources: 'Pastas de origem' };
  $('#heading').textContent = titles[screen];
  $('#up').hidden = !(screen === 'library' && folder);
  $('#tools').hidden = screen !== 'library';
  document.querySelectorAll('#nav [data-screen]').forEach((b) => b.classList.toggle('on', b.dataset.screen === screen));
  let html = '';
  if (screen === 'library') {
    if (!lib.sources.length) {
      html = '<p class="hint">Comece escolhendo a pasta onde estão os seus quadrinhos.</p><button class="primary" data-add>+ Adicionar pasta</button>';
    } else if ($('#search').value.trim() || $('#filter').value !== 'all') {
      const pool = folder ? deepComics(folder) : lib.comics;
      html = grid(pool.filter(matches).sort(sorters[prefs.sort]).map(comicCard));
    } else {
      const folders = childFolders(folder).sort((a, b) => collator.compare(a.name, b.name));
      if (prefs.sort === 'za') folders.reverse();
      html = grid([...folders.map(folderCard), ...comicsIn(folder).sort(sorters[prefs.sort]).map(comicCard)]);
    }
  } else if (screen === 'recent') {
    const list = lib.comics.filter((c) => progress[c.id]).sort((a, b) => progress[b.id].at - progress[a.id].at);
    html = grid(list.slice(0, 40).map(comicCard));
  } else if (screen === 'favorites') {
    const pages = [...favPages].map((k) => { const [id, n] = k.split(':'); return { c: byId(id), n: Number(n) }; }).filter((x) => x.c);
    html = `<h2>Quadrinhos</h2>${grid(lib.comics.filter((c) => favs.has(c.id)).sort(sorters.az).map(comicCard))}<h2>Páginas favoritas</h2>` +
      grid(pages.map(({ c, n }) => `<button class="favpage" data-open="${c.id}" data-page="${n}"><img loading="lazy" decoding="async" alt="" src="${pageUrl(c.id, n)}">${esc(c.title)}, pág. ${n}</button>`));
  } else {
    html = '<p class="hint">Subpastas aparecem como pastas na biblioteca. Remover uma pasta daqui não apaga nenhum arquivo.</p>' +
      lib.sources.map((s, i) => `<div class="row"><div><strong>${esc(s.path)}</strong><small>${s.ok ? `${s.found} HQ${s.found === 1 ? ' encontrada' : 's encontradas'}` : 'Pasta não encontrada'}</small></div><button data-refresh>Atualizar</button><button data-remove="${i}">Remover</button></div>`).join('') +
      '<button class="primary" data-add>+ Adicionar pasta</button>';
  }
  $('#content').innerHTML = html;
}

async function toggleFav(id, page) {
  const set = page ? favPages : favs, key = page ? `${id}:${page}` : id, on = !set.has(key);
  await call('set_favorite', { id, page: page || null, on });
  on ? set.add(key) : set.delete(key);
}

$('#content').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.open) openComic(b.dataset.open, Number(b.dataset.page) || 0);
  else if (b.dataset.folder) { folder = b.dataset.folder; render(); }
  else if (b.dataset.fav) { await toggleFav(b.dataset.fav); const top = $('#content').scrollTop; render(); $('#content').scrollTop = top; }
  else if ('add' in b.dataset) { if (await call('add_source')) reload(); }
  else if ('refresh' in b.dataset) reload();
  else if (b.dataset.remove) { await call('remove_source', { path: lib.sources[b.dataset.remove].path }); reload(); }
});
$('#nav').addEventListener('click', (e) => { const s = e.target.dataset.screen; if (s) { screen = s; folder = null; render(); } });
$('#up').addEventListener('click', () => { folder = lib.folders.find((f) => f.id === folder).parent; render(); });
$('#search').addEventListener('input', () => { clearTimeout(render.t); render.t = setTimeout(render, 150); });
$('#filter').addEventListener('change', render);
$('#sort').addEventListener('change', () => { prefs.sort = $('#sort').value; savePrefs(); render(); });

/* ---------- Leitor ---------- */
const stage = $('#stage');
const ZOOMS = [1, 1.25, 1.5, 2, 2.5, 3, 4];
let zoom = 1;
let drawId = 0, preload = [], observer = null, saveTimer = 0, fullscreen = false;

async function openComic(id, page) {
  const comic = byId(id);
  if (!comic) return;
  let total;
  try { total = await call('open_comic', { id }); } catch { return; }
  flushProgress();
  const p = progress[id];
  const start = page || (p && p.page < p.total ? p.page : 1);
  // O zoom vale até trocar de HQ.
  if (reader?.comic.id !== id) zoom = 1;
  reader = { comic, total, page: Math.min(start, total) };
  $('#shell').hidden = true;
  $('#reader').hidden = false;
  $('#title').textContent = comic.title;
  $('#slider').max = total;
  $('#total').textContent = total;
  draw();
  stage.focus();
}

function closeReader() {
  flushProgress();
  if (fullscreen) toggleFullscreen();
  teardown();
  reader = null;
  $('#reader').hidden = true;
  $('#shell').hidden = false;
  render();
}
function teardown() {
  drawId++;
  observer?.disconnect();
  observer = null;
  preload = [];
  stage.replaceChildren();
}

function flushProgress() {
  clearTimeout(saveTimer);
  if (!reader || !saveTimer) return;
  saveTimer = 0;
  const { comic, page, total } = reader;
  // Na visão de duas páginas, ver o último par conta como lido.
  const seen = Math.max(...visiblePages(page));
  call('save_progress', { id: comic.id, page: seen, total });
  progress[comic.id] = { page: seen, total, at: Math.floor(Date.now() / 1000) };
}

/** Duas páginas: a capa fica sozinha, depois 2-3, 4-5... */
function visiblePages(page) {
  if (prefs.layout !== 'two' || page === 1) return [page];
  const first = page - (page % 2);
  return first + 1 <= reader.total ? [first, first + 1] : [first];
}

function syncBars() {
  const { comic, page, total } = reader;
  $('#slider').value = page;
  $('#pageNum').textContent = visiblePages(page).join('-');
  for (const [el, on, label] of [['#favPage', favPages.has(`${comic.id}:${page}`), 'Página'], ['#favComic', favs.has(comic.id), 'HQ']]) {
    $(el).textContent = `${on ? '★' : '☆'} ${label}`;
    $(el).classList.toggle('star-on', on);
  }
  for (const key of ['fit', 'layout']) document.querySelectorAll(`#${key} button`).forEach((b) => b.classList.toggle('on', b.dataset.v === prefs[key]));
  $('#manga').classList.toggle('on', prefs.manga);
  $('#slider').style.direction = prefs.manga ? 'rtl' : 'ltr';
  $('#left').setAttribute('aria-label', prefs.manga ? 'Próxima página' : 'Página anterior');
  $('#right').setAttribute('aria-label', prefs.manga ? 'Página anterior' : 'Próxima página');
  $('#left').hidden = $('#right').hidden = prefs.layout === 'scroll';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushProgress, 600);
  const siblings = comicsIn(comic.folder);
  $('#prevComic').disabled = $('#nextComic').disabled = siblings.length < 2;
}

function image(n) {
  const img = new Image();
  img.decoding = 'async';
  img.alt = `Página ${n}`;
  img.draggable = false;
  img.src = pageUrl(reader.comic.id, n);
  return img;
}

async function draw() {
  stage.className = `fit-${prefs.fit}`;
  if (prefs.layout === 'scroll') return drawStrip();
  teardownStripOnly();
  const id = ++drawId;
  const pages = visiblePages(reader.page);
  reader.page = pages[0];
  syncBars();
  const imgs = pages.map(image);
  if (prefs.manga) imgs.reverse();
  await Promise.all(imgs.map((i) => i.decode().catch(() => toast('Não foi possível abrir esta página.'))));
  if (id !== drawId) return; // o usuário já passou adiante
  const spread = document.createElement('div');
  spread.className = `spread${pages.length > 1 ? ' two' : ''}`;
  spread.append(...imgs);
  stage.replaceChildren(spread);
  applyZoom();
  toPageStart();
  const last = pages[pages.length - 1];
  preload = [last + 1, last + 2, pages[0] - 1].filter((n) => n >= 1 && n <= reader.total).map(image);
}
function teardownStripOnly() { observer?.disconnect(); observer = null; }

/** Rolagem contínua: só as páginas perto da tela ficam na memória. */
function drawStrip() {
  teardown();
  const strip = document.createElement('div');
  strip.className = 'strip';
  for (let n = 1; n <= reader.total; n++) {
    const slot = document.createElement('div');
    slot.dataset.n = n;
    strip.append(slot);
  }
  stage.append(strip);
  observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting && !target.firstChild) {
        const img = image(Number(target.dataset.n));
        img.onload = () => { target.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`; };
        target.append(img);
      } else if (!isIntersecting) target.replaceChildren();
    }
  }, { root: stage, rootMargin: '100% 0px' });
  [...strip.children].forEach((s) => observer.observe(s));
  applyZoom();
  strip.children[reader.page - 1].scrollIntoView();
  syncBars();
}

stage.addEventListener('scroll', () => {
  if (!reader || prefs.layout !== 'scroll' || stage.dataset.busy) return;
  stage.dataset.busy = '1';
  requestAnimationFrame(() => {
    delete stage.dataset.busy;
    if (!reader || prefs.layout !== 'scroll') return;
    const slots = stage.firstChild.children, mid = stage.scrollTop + stage.clientHeight / 2;
    let lo = 0, hi = slots.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; slots[m].offsetTop <= mid ? (lo = m) : (hi = m - 1); }
    if (reader.page !== lo + 1) { reader.page = lo + 1; syncBars(); }
  });
}, { passive: true });

/** Início da leitura: topo, à esquerda (à direita no modo mangá). */
function toPageStart() {
  stage.scrollTo(prefs.manga ? stage.scrollWidth : 0, 0);
}

/** Mede o tamanho em 100% e multiplica pelo nível de zoom. */
function applyZoom() {
  $('#zoomReset').textContent = `${Math.round(zoom * 100)}%`;
  stage.classList.toggle('zoomed', zoom > 1);
  const strip = stage.querySelector('.strip');
  const targets = strip ? [strip] : [...stage.querySelectorAll('.spread img')];
  for (const el of targets) el.style.cssText = '';
  if (zoom === 1) return;
  const widths = targets.map((el) => el.getBoundingClientRect().width);
  targets.forEach((el, i) => {
    el.style.width = `${widths[i] * zoom}px`;
    el.style.height = strip ? '' : 'auto';
    el.style.maxWidth = el.style.maxHeight = 'none';
  });
}

/** Amplia mantendo parado o ponto sob o mouse (ou o centro da tela). */
function setZoom(value, x = stage.clientWidth / 2, y = stage.clientHeight / 2) {
  if (value === zoom) return;
  const content = stage.firstElementChild;
  if (!content) return;
  const before = content.getBoundingClientRect();
  const fx = (x - before.left) / before.width, fy = (y - before.top) / before.height;
  zoom = value;
  applyZoom();
  const after = content.getBoundingClientRect();
  stage.scrollBy(after.left + fx * after.width - x, after.top + fy * after.height - y);
}
function zoomStep(dir, x, y) {
  const i = ZOOMS.indexOf(zoom);
  setZoom(ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, i + dir))], x, y);
}

function goTo(n) {
  reader.page = Math.max(1, Math.min(reader.total, n));
  if (prefs.layout === 'scroll') { stage.firstChild.children[reader.page - 1].scrollIntoView(); syncBars(); } else draw();
}
function step(dir) {
  const pages = visiblePages(reader.page);
  const next = dir > 0 ? pages[pages.length - 1] + 1 : pages[0] - 1;
  if (next >= 1 && next <= reader.total) goTo(next);
}
function sibling(dir) {
  const list = comicsIn(reader.comic.folder).sort(sorters.az);
  const i = list.findIndex((c) => c.id === reader.comic.id);
  openComic(list[(i + dir + list.length) % list.length].id, 0);
}
function toggleFullscreen() {
  fullscreen = !fullscreen;
  call('set_fullscreen', { on: fullscreen });
}
function setPref(key, value) {
  if (prefs[key] === value) return;
  if (key === 'layout') teardown();
  prefs[key] = value;
  savePrefs();
  draw();
}

let drag = null, dragged = false;
stage.addEventListener('pointerdown', (e) => {
  dragged = false;
  if (e.button !== 0 || e.pointerType !== 'mouse') return;
  drag = { x: e.clientX, y: e.clientY, left: stage.scrollLeft, top: stage.scrollTop };
});
window.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (Math.abs(dx) + Math.abs(dy) > 6) dragged = true;
  if (dragged) stage.scrollTo(drag.left - dx, drag.top - dy);
});
window.addEventListener('pointerup', () => (drag = null));
window.addEventListener('pointercancel', () => (drag = null));
stage.addEventListener('click', (e) => {
  // Fim de um arrasto ou clique na barra de rolagem não vira página.
  if (dragged || e.clientX >= stage.clientWidth || e.clientY >= stage.clientHeight) return;
  const x = e.clientX / stage.clientWidth;
  if (prefs.layout !== 'scroll' && x < 0.25) step(prefs.manga ? 1 : -1);
  else if (prefs.layout !== 'scroll' && x > 0.75) step(prefs.manga ? -1 : 1);
  else $('#reader').classList.toggle('menu-off');
});
stage.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  if (Date.now() - (setZoom.last || 0) < 80) return;
  setZoom.last = Date.now();
  zoomStep(e.deltaY < 0 ? 1 : -1, e.clientX, e.clientY);
}, { passive: false });
window.addEventListener('resize', () => reader && applyZoom());
$('#zoomOut').onclick = () => zoomStep(-1);
$('#zoomIn').onclick = () => zoomStep(1);
$('#zoomReset').onclick = () => setZoom(1);
$('#back').onclick = closeReader;
$('#left').onclick = () => step(prefs.manga ? 1 : -1);
$('#right').onclick = () => step(prefs.manga ? -1 : 1);
$('#favPage').onclick = async () => { await toggleFav(reader.comic.id, reader.page); syncBars(); };
$('#favComic').onclick = async () => { await toggleFav(reader.comic.id); syncBars(); };
$('#fit').onclick = (e) => e.target.dataset.v && setPref('fit', e.target.dataset.v);
$('#layout').onclick = (e) => e.target.dataset.v && setPref('layout', e.target.dataset.v);
$('#manga').onclick = () => setPref('manga', !prefs.manga);
$('#full').onclick = toggleFullscreen;
$('#prevComic').onclick = () => sibling(-1);
$('#nextComic').onclick = () => sibling(1);
$('#slider').oninput = () => ($('#pageNum').textContent = $('#slider').value);
$('#slider').onchange = () => goTo(Number($('#slider').value));

document.addEventListener('keydown', (e) => {
  if (!reader) return;
  const forward = prefs.manga ? 'ArrowLeft' : 'ArrowRight', backward = prefs.manga ? 'ArrowRight' : 'ArrowLeft';
  const paged = prefs.layout !== 'scroll';
  let action;
  if (e.key === 'Escape') action = () => (fullscreen ? toggleFullscreen() : closeReader());
  else if (e.key.toLowerCase() === 'f') action = toggleFullscreen;
  else if (e.key === '+' || e.key === '=') action = () => zoomStep(1);
  else if (e.key === '-') action = () => zoomStep(-1);
  else if (e.key === '0') action = () => setZoom(1);
  // Mesmo com zoom, as setas sempre viram a página.
  else if (paged && (e.key === forward || e.key === 'ArrowDown' || e.key === 'PageDown')) action = () => step(1);
  else if (paged && (e.key === backward || e.key === 'ArrowUp' || e.key === 'PageUp')) action = () => step(-1);
  if (!action) return;
  e.preventDefault(); // também impede a barra de páginas e o zoom do navegador
  action();
});
window.addEventListener('pagehide', flushProgress);
reload();
