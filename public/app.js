// The library page, after the style-book template folders-light: sidebar with search and a folder tree,
// breadcrumb bar, a row of illustrated topic folders, an activity-style feed, and a reading panel.
// Data comes from the app's own API; the topic tree and each item's topic are the server's (src/taxonomy.ts).
import { translate, detectLang } from './i18n.js'
import { itemRoute } from './item-route.js'
import { tileOf, justify, zoomOf, sourceLabel, rowPic } from './grid.js'
import { MAX_FILES, looksLikeImage, prepareImage, withType, fmtBytes, sendPicture } from './upload.js'
import { looksLikeVideo, planVideo, uploadVideo, stamp, seekOf } from './video.js'

const $ = (s, r = document) => r.querySelector(s)
const $$ = (s, r = document) => [...r.querySelectorAll(s)]
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const store = {
  get(k) { try { return localStorage.getItem(k) } catch { return null } },
  set(k, v) { try { localStorage.setItem(k, v) } catch {} },
}
// The app's name: localStorage keys and the page title (see AGENTS.md, "Renaming").
const APP = 'cubby', APP_TITLE = 'Cubby'
const key = (k) => `${APP}.${k}`
// the server answers errors as codes; the page says them in its own language
const errText = (code) => { const k = `err.${code}`, s = t(k); return s === k ? code : s }
const api = async (path, init) => {
  const res = await fetch(path, init)
  const body = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))
  if (!res.ok || body.ok === false) throw Object.assign(new Error(errText(body.error || `HTTP ${res.status}`)), { code: body.error })
  return body
}
const post = (path, body, method = 'POST') =>
  api(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })

const url0 = new URL(location.href)
let lang = detectLang(store.get(key('lang')), navigator.languages || [navigator.language], url0.searchParams.get('lang'))
const t = (k, v) => translate(lang, k, v)
const UNSORTED = '__unsorted'
const RECENT = '__recent', RECENT_DAYS = 7     // "Recently added": kept in the last 7 days (the server counts the same, src/taxonomy.ts)
const pseudo = (cat) => cat === UNSORTED || cat === RECENT
const TYPES = ['', 'x', 'webpage', 'video', 'image', 'text']
const VIEWS = ['list', 'grid']   // the feed as an activity list, or as a grid of pictures (X posts show their screenshot)
const narrow = () => matchMedia('(max-width: 860px)').matches

const S = {
  cat: url0.searchParams.get('cat') || '', sub: url0.searchParams.get('sub') || '',
  type: TYPES.includes(url0.searchParams.get('type') || '') ? (url0.searchParams.get('type') || '') : '',
  tag: '', q: '',
  view: VIEWS.includes(url0.searchParams.get('view')) ? url0.searchParams.get('view') : VIEWS.includes(store.get(key('view'))) ? store.get(key('view')) : 'list',
  items: [], tags: [], cats: null, loading: true, error: null,
  open: null,            // the item shown in the reader
  highlights: [],
}
let expanded = new Set((() => { try { return JSON.parse(store.get(key('open')) || '[]') } catch { return [] } })())

// ---------- names, colours, formats ----------
const rows = () => S.cats ? S.cats.categories.flatMap((c) => [c, ...c.children]) : []
const byId = (id) => rows().find((r) => r.id === id)
const topIndex = (id) => (S.cats?.categories || []).findIndex((c) => c.id === id)
const nameOf = (r) => (r ? (lang === 'en' ? r.name_en : r.name_zh) : '')
const itemTitle = (it) => it.title || it.url || (it.type === 'text' ? t('textNote') : it.type === 'image' ? t('uploadedImage') : t('untitled'))
const plain = (md) => String(md || '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  .replace(/^\s*[-*]\s+/gm, '').replace(/[#*`>|]/g, '').replace(/\s+/g, ' ').trim()
const cleanWho = (s) => String(s || '').replace(/\s*\(@[^)]*\)\s*$/, '').replace(/^@/, '').trim()
const locale = () => (lang === 'en' ? 'en-US' : 'zh-CN')
const fmtTime = (iso) => new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', hour12: false })
const fmtDateTime = (iso) => iso ? new Date(iso).toLocaleString(locale(), { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : ''
const fmtSize = (n) => n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`
const dayKey = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` }
function dayLabel(iso) {
  const d = new Date(iso), now = new Date()
  const y = new Date(now); y.setDate(now.getDate() - 1)
  const date = d.toLocaleDateString(locale(), { ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}), month: 'long', day: 'numeric', weekday: 'short' })
  if (dayKey(iso) === dayKey(now.toISOString())) return [t('today'), date]
  if (dayKey(iso) === dayKey(y.toISOString())) return [t('yesterday'), date]
  return [date, '']
}
// short "how long ago" for folder labels: 9小时前 / 9h (the template's "Updated 2h")
function ago(iso) {
  const s = (Date.now() - new Date(iso)) / 1000
  if (s < 60) return t('justNow')
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto', style: 'narrow' })
  const short = { year: 'y', month: 'mo', week: 'w', day: 'd', hour: 'h', minute: 'm' }
  for (const [u, n] of [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]]) {
    if (s >= n) return lang === 'en' ? `${Math.floor(s / n)}${short[u]}` : rtf.format(-Math.floor(s / n), u)
  }
}
const glyph = (type) => `<svg class="glyph" aria-hidden="true"><use href="#g-${['x', 'webpage', 'video', 'image', 'text'].includes(type) ? type : 'webpage'}"/></svg>`

// Folder skins: the template's four folders (teal glass, orange, violet, grey zip) and six more in the same build.
// A topic keeps its skin in the sidebar icon and on its folder card; subtopics use their parent's colour.
const SKINS = [
  { c: '#46625f', fb: '#2d3a3a', f: ['rgba(150,180,180,.92)', 'rgba(70,98,98,.96)', '#2f4444'], k: 'papers', glass: true },
  { c: '#ff7a45', fb: '#f07a52', f: ['#ff9d6c', '#ff7a45', '#f4682f'], k: 'cards' },
  { c: '#8b7fe6', fb: '#6e64c9', f: ['rgba(176,166,245,.88)', '#8b7fe6', '#7468d6'], k: 'photos', glass: true },
  { c: '#a3a3a8', fb: 'linear-gradient(#e2e2e6,#d7d7dc)', f: ['#f7f7f9', '#f1f1f4', '#ececf0'], k: 'zip' },
  { c: '#2f62d6', fb: '#2448a8', f: ['#7ea2f2', '#4673e0', '#3361d0'], k: 'papers' },
  { c: '#f0506e', fb: '#c93a58', f: ['#ff8fa3', '#f0506e', '#de3d5d'], k: 'cards' },
  { c: '#e0a325', fb: '#c48a12', f: ['#ffd877', '#f2b632', '#e2a11c'], k: 'photos' },
  { c: '#2f8a4c', fb: '#22663a', f: ['#79c493', '#3f9a5c', '#2f8a4c'], k: 'papers' },
  { c: '#4a4a4f', fb: '#2b2b30', f: ['#85858d', '#55555b', '#3f3f45'], k: 'cards' },
  { c: '#d9472b', fb: '#a8331d', f: ['#f28a74', '#d9472b', '#c63c22'], k: 'photos' },
]
const skinAt = (i) => SKINS[((i % SKINS.length) + SKINS.length) % SKINS.length]
const KINDS = ['papers', 'cards', 'photos']
const folderIcon = (color, light = false) => `<svg class="fi" viewBox="0 0 17 14" aria-hidden="true" style="fill:${light ? `color-mix(in srgb,${color} 55%,#fff)` : color}"><path d="M1 3a2 2 0 0 1 2-2h3.6l1.6 1.6H14a2 2 0 0 1 2 2V11a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2Z"/><path d="M1 5.2h15V11a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2Z" opacity=".85"/></svg>`

// Avatars: a stable colour per author or site, the first letter on it; no author → the type glyph.
const AV = ['#6b55d6', '#7a5a3e', '#0f6b63', '#2f8a4c', '#2f62d6', '#c2412b', '#9a6a00', '#b0306a', '#0e7490', '#4a4a4f']
const hash = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.codePointAt(0)) >>> 0; return h }
const initial = (s) => ([...cleanWho(s)][0] || '').toUpperCase()
const avColor = (key) => AV[hash(key) % AV.length]
function avatar(it) {
  const who = it.author || it.site || ''
  const ch = who ? initial(who) : ''
  return `<span class="av" style="--av:${avColor(who || it.type)}" aria-hidden="true">${ch ? esc(ch) : glyph(it.type)}</span>`
}

const icHome = '<svg class="i" viewBox="0 0 24 24"><path d="M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1Z"/></svg>'
const icInbox = '<svg class="i" viewBox="0 0 24 24"><path d="M4 13 6.5 5.5h11L20 13v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1Z"/><path d="M4 13h4.5l1 2h5l1-2H20"/></svg>'
const icCaret = '<svg class="i" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>'
const icSep = '<svg class="i" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>'
const icClock = '<svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.5 2"/></svg>'

// ---------- static text ----------
function applyStatic() {
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN'
  $$('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n) })
  const phone = matchMedia('(max-width: 640px)').matches
  $$('[data-i18n-ph]').forEach((el) => { el.placeholder = t(phone && el.dataset.i18nPh === 'capture' ? 'captureShort' : el.dataset.i18nPh) })
  $$('[data-i18n-label]').forEach((el) => { el.setAttribute('aria-label', t(el.dataset.i18nLabel)) })
  $$('[data-i18n-title]').forEach((el) => { el.title = t(el.dataset.i18nTitle) })
  capPlaceholder(); renderTray()
  $$('[data-lang]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === lang)))
  $('#searchKey').textContent = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘K' : 'Ctrl K'
  renderTheme()
}
// drop a one-off ?lang= / ?theme= hint once the person makes their own choice
function dropHint(k) { const u = new URL(location.href); if (u.searchParams.has(k)) { u.searchParams.delete(k); history.replaceState(history.state, '', u) } }

// ---------- theme: system → light → dark ----------
const THEMES = ['system', 'light', 'dark']
const themeHint = url0.searchParams.get('theme')
let theme = themeHint === 'light' || themeHint === 'dark' ? themeHint : THEMES.includes(store.get(key('theme'))) ? store.get(key('theme')) : 'system'
function renderTheme() {
  if (theme === 'system') delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = theme
  $('#themeLabel').textContent = t(`theme.${theme}`)
}
$('#themeBtn').onclick = () => { theme = THEMES[(THEMES.indexOf(theme) + 1) % 3]; store.set(key('theme'), theme); dropHint('theme'); renderTheme() }
$$('[data-lang]').forEach((b) => b.onclick = () => {
  lang = b.dataset.lang; store.set(key('lang'), lang); dropHint('lang')
  applyStatic(); renderAll()
  if (S.open) renderReader()
})

// In the system bar the panel's language and theme hold, and change while the page is open; they are not saved.
addEventListener('space-bar', (e) => {
  theme = e.detail.theme
  if (e.detail.lang === lang) return renderTheme()
  lang = e.detail.lang
  applyStatic(); renderAll()
  if (S.open) renderReader()
})

// ---------- loading ----------
let listRequest = 0
async function loadList() {
  const mine = ++listRequest
  S.loading = !S.items.length; S.error = null
  if (S.loading) renderList()
  const p = new URLSearchParams()
  if (S.q) p.set('q', S.q)
  if (S.type) p.set('type', S.type)
  if (S.tag) p.set('tag', S.tag)
  if (S.cat === RECENT) p.set('days', RECENT_DAYS)
  else if (S.cat) p.set('category', S.cat)
  if (S.sub) p.set('subcategory', S.sub)
  try {
    // tag counts are per topic on the server; the recent view has none of its own, so it shows no tag chips
    const [items, tags] = await Promise.all([api(`/api/items?${p}`),
      S.cat === RECENT ? { data: [] } : api(`/api/tags?${new URLSearchParams(S.cat ? { category: S.cat } : {})}`)])
    if (mine !== listRequest) return
    S.items = items.data; S.tags = tags.data
  } catch (e) {
    if (mine !== listRequest) return
    S.error = e.message
  }
  S.loading = false
  renderHead(); renderList(); renderPos()
  clearTimeout(loadList.timer)
  // look again while something is being fetched, or a fresh item still waits for its summary
  const fresh = (i) => i.status === 'done' && !i.summary && !i.ai_error && Date.now() - new Date(i.saved_at) < 10 * 60000
  if (S.items.some((i) => i.status === 'pending' || i.status === 'processing' || fresh(i))) loadList.timer = setTimeout(loadList, 4000)
}

let catsRequest = 0, wasBusy = false
async function loadCats() {
  const mine = ++catsRequest
  try {
    const r = await api('/api/categories')
    if (mine !== catsRequest) return
    S.cats = r.data
  } catch (e) {
    if (!S.cats) S.cats = { categories: [], total: 0, unsorted: 0, manual: 0, status: { error: e.message } }
  }
  if (S.cat && !pseudo(S.cat) && !byId(S.cat)) { S.cat = ''; S.sub = '' }
  renderSide(); renderHead()
  const st = S.cats.status || {}
  const busy = st.generating || st.classifying
  clearTimeout(loadCats.timer)
  if (busy) loadCats.timer = setTimeout(loadCats, 4000)
  if (wasBusy && !busy) loadList()        // sorting finished: show where things landed
  else if (busy && (loadCats.ticks = (loadCats.ticks || 0) + 1) % 3 === 0) loadList()
  wasBusy = busy
}

// ---------- sidebar ----------
const hrefFor = (cat, sub = '') => `?${new URLSearchParams({ ...(cat ? { cat } : {}), ...(sub ? { sub } : {}) })}`
const isCurrent = (cat, sub = '') => S.cat === cat && S.sub === sub
function navLink({ cat, label, count, icon }) {
  return `<a class="nav" href="${esc(hrefFor(cat))}" data-cat="${esc(cat)}" data-sub=""${isCurrent(cat) ? ' aria-current="page"' : ''}>
    ${icon}<span class="nm">${esc(label)}</span><span class="n">${count ?? ''}</span></a>`
}
function treeNode({ cat, sub = '', label, count, color, light = false, kids = '', open = false }) {
  const on = isCurrent(cat, sub)
  return `<li><div class="node${on ? ' on' : ''}">
      ${kids ? `<button class="car" type="button" data-toggle="${esc(cat)}" aria-expanded="${open}" aria-label="${esc(label)}">${icCaret}</button>` : '<span class="car none"></span>'}
      <a href="${esc(hrefFor(cat, sub))}" data-cat="${esc(cat)}" data-sub="${esc(sub)}"${on ? ' aria-current="page"' : ''}>${folderIcon(color, light)}<span class="nm">${esc(label)}</span><span class="n">${count ?? ''}</span></a>
    </div>${kids ? `<ul${open ? '' : ' hidden'}>${kids}</ul>` : ''}</li>`
}
function renderSide() {
  const c = S.cats || { categories: [], total: '', unsorted: '', recent: '' }
  $('#wsCount').textContent = S.cats ? t('wsCount', { n: c.total }) : ''
  $('#navTop').innerHTML = `<li>${navLink({ cat: RECENT, label: t('recentNav'), count: c.recent, icon: icClock })}</li>
    <li>${navLink({ cat: '', label: t('allItems'), count: c.total, icon: icHome })}</li>
    <li>${navLink({ cat: UNSORTED, label: t('unsorted'), count: c.unsorted, icon: icInbox })}</li>`
  $('#tree').innerHTML = c.categories.map((top, i) => {
    const color = skinAt(i).c
    const kids = top.children.map((k) => treeNode({ cat: top.id, sub: k.id, label: nameOf(k), count: k.count, color, light: true })).join('')
    return treeNode({ cat: top.id, label: nameOf(top), count: top.count, color, kids, open: expanded.has(top.id) || S.cat === top.id })
  }).join('')
  renderClassify()
}

function renderClassify() {
  const c = S.cats, st = c?.status || {}
  if (!c) { $('#classify').innerHTML = ''; return }
  const sorted = c.categories.reduce((n, x) => n + x.count, 0)
  const line = st.generating ? t('cls.generating') : st.classifying ? t('cls.classifying', { n: st.queued })
    : !st.hasTaxonomy ? t('cls.none') : st.queued ? t('cls.queued', { n: st.queued })
    : t('cls.done', { sorted, total: sorted + c.unsorted })
  const busy = st.generating || st.classifying
  if (st.model === false) { $('#classify').innerHTML = `<p class="cls-line">${esc(t('cls.noModel'))}</p>`; return }
  $('#classify').innerHTML = `<p class="cls-line">${busy ? '<span class="pulse" aria-hidden="true"></span>' : ''}${esc(line)}</p>
    ${st.error && !busy ? `<p class="cls-err">${esc(st.error)}</p>` : ''}
    ${st.hasTaxonomy ? '' : `<div class="cls-acts"><button class="tbtn" type="button" data-act="generate" title="${esc(t('generateTip'))}" ${busy ? 'disabled' : ''}>${esc(t('generate'))}</button></div>
    ${busy ? '' : `<ul class="cls-help"><li><b>${esc(t('generate'))}</b>${esc(t('generateTip'))}</li></ul>`}`}`
}

$('#side').addEventListener('click', (e) => {
  const tw = e.target.closest('[data-toggle]')
  if (tw) {
    const id = tw.dataset.toggle
    const open = tw.getAttribute('aria-expanded') !== 'true'
    open ? expanded.add(id) : expanded.delete(id)
    store.set(key('open'), JSON.stringify([...expanded]))
    tw.setAttribute('aria-expanded', String(open))
    tw.closest('li').querySelector('ul').hidden = !open
    return
  }
  const act = e.target.closest('[data-act]')?.dataset.act
  if (act === 'generate') confirmDialog({ text: t('generateConfirm'), hint: true, onGo: async (hint) => {
    await post('/api/taxonomy/generate', { hint }); loadCats()
  } })
})
// any in-page link to a topic (sidebar, breadcrumb, folder card) changes the view without a reload;
// on a phone the drawer stays open on a topic with subtopics (it unfolds) and closes on a last-level one
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-cat]')
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return
  const branch = !!a.closest('#side .node')?.querySelector('[data-toggle]')
  e.preventDefault(); go(a.dataset.cat, a.dataset.sub)
  if (!branch) closeDrawer()
})

function go(cat, sub = '') {
  S.cat = cat || ''; S.sub = sub || ''; S.tag = ''
  if (S.cat && !pseudo(S.cat)) expanded.add(S.cat)
  syncUrl()
  renderSide(); renderHead()
  S.items = []; loadList()
  window.scrollTo({ top: 0 })
}
function syncUrl() {
  const u = new URL(location.href)
  for (const [k, v] of [['cat', S.cat], ['sub', S.sub], ['type', S.type], ['view', S.view === 'grid' ? 'grid' : '']]) v ? u.searchParams.set(k, v) : u.searchParams.delete(k)
  if (u.href !== location.href) history.replaceState(history.state, '', u)
}

// ---------- breadcrumb, page head, folders ----------
function renderHead() {
  const top = S.cat && !pseudo(S.cat) ? byId(S.cat) : null
  const sub = S.sub ? byId(S.sub) : null
  const filtered = !!(S.q || S.tag || S.type)
  const name = S.cat === UNSORTED ? t('unsorted') : S.cat === RECENT ? t('recentNav') : sub ? nameOf(sub) : top ? nameOf(top) : S.cat && !S.cats ? '' : t('allItems')
  document.title = S.cat && name ? `${name} · ${APP_TITLE}` : APP_TITLE

  const parts = [{ label: t('library'), cat: '' }]
  if (S.cat === UNSORTED) parts.push({ label: t('unsorted'), cat: UNSORTED })
  else if (S.cat === RECENT) parts.push({ label: t('recentNav'), cat: RECENT })
  else if (top) { parts.push({ label: nameOf(top), cat: top.id }); if (sub) parts.push({ label: nameOf(sub), cat: top.id, sub: sub.id }) }
  if (S.q) parts.push({ label: t('searchFor', { q: S.q }) })
  $('#crumb').innerHTML = parts.map((p, i) => i === parts.length - 1
    ? `<b aria-current="page">${esc(p.label)}</b>`
    : `<a href="${esc(hrefFor(p.cat, p.sub))}" data-cat="${esc(p.cat)}" data-sub="${esc(p.sub || '')}">${esc(p.label)}</a>${icSep}`).join('')

  const total = S.cat === UNSORTED ? S.cats?.unsorted : S.cat === RECENT ? S.cats?.recent : sub ? sub.count : top ? top.count : S.cats?.total
  $('#catName').textContent = name
  $('#catCount').textContent = filtered ? (S.loading ? '' : t('count', { n: S.items.length })) : total != null ? t('count', { n: total }) : ''
  $('#catDesc').textContent = S.cat === UNSORTED ? t('unsortedHint') : S.cat === RECENT ? t('recentHint', { n: RECENT_DAYS }) : sub ? (sub.description || '') : top ? (top.description || '') : t('allHint')
  $('#feedH').textContent = t(S.q ? 'results' : !S.cat && !filtered ? 'recent' : 'itemsH')

  const tags = S.tags.slice(0, 14)
  $('#tagchips').innerHTML = tags.length > 2 ? `<span class="tagchips-h">${esc(t('frequentTags'))}</span>` + tags.map((x) =>
    `<button type="button" data-tagchip="${esc(x.tag)}" aria-pressed="${S.tag === x.tag}">${esc(x.tag)}<span class="n">${x.count}</span></button>`).join('') : ''
  renderFolders()
  renderTypes()
}
$('#tagchips').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tagchip]')
  if (!b) return
  S.tag = S.tag === b.dataset.tagchip ? '' : b.dataset.tagchip
  renderHead(); S.items = []; loadList()
})

// The folder row: topics on the home view, a topic's subtopics inside it; hidden while searching or filtering.
function renderFolders() {
  const top = S.cat && !pseudo(S.cat) ? byId(S.cat) : null
  const list = !S.cats || S.q || S.tag || S.type || S.sub ? [] : !S.cat ? S.cats.categories : top ? top.children : []
  $('#foldersSec').hidden = !list.length
  if (!list.length) { $('#folders').innerHTML = ''; return }
  $('#foldersH').textContent = t(S.cat ? 'subtopics' : 'topics')
  // newest item and the two latest authors per folder, from the list already loaded (newest first)
  const seen = new Map()
  for (const it of S.items) {
    const k = S.cat ? it.subcategory : it.category
    if (!k) continue
    const f = seen.get(k) || seen.set(k, { latest: it.saved_at, whos: [] }).get(k)
    const who = it.author || it.site
    if (who && f.whos.length < 2 && !f.whos.includes(who)) f.whos.push(who)
  }
  const pi = top ? topIndex(top.id) : 0
  $('#folders').innerHTML = list.map((c, i) => {
    const skin = skinAt(top ? pi : i)
    const kind = top ? (skin.k === 'zip' ? ['zip', ...KINDS][i % 4] : KINDS[(KINDS.indexOf(skin.k) + i) % 3]) : skin.k
    return folderCard({ c, skin, kind, info: seen.get(c.id), href: hrefFor(top ? top.id : c.id, top ? c.id : ''), cat: top ? top.id : c.id, sub: top ? c.id : '' })
  }).join('')
}
function folderCard({ c, skin, kind, info, href, cat, sub }) {
  const name = nameOf(c), ch = [...name][0] || ''
  const upd = info?.latest ? t('updated', { when: ago(info.latest) }) : ''
  const pill = upd ? `<span class="glass-pill">${esc(upd)}</span>` : ''
  const peek = kind === 'papers' ? '<div class="peek p1 paper"><i></i><i></i><i></i><i></i></div><div class="peek p2 paper"><i></i><i></i><i></i><i></i></div>'
    : kind === 'cards' ? `<div class="peek p1 card-p"></div><div class="peek p2 card-p">${esc(ch)}</div><div class="peek p3 card-p"></div>`
    : kind === 'photos' ? '<div class="peek p1 photo-p"></div><div class="peek p2 photo-p"></div>' : ''
  const front = kind === 'zip' ? `<div class="zip"><b></b><i></i></div><span class="chip">${esc(t('count', { n: c.count }))}</span>`
    : kind === 'papers' ? `${info?.whos.length ? `<span class="avs">${info.whos.map((w) => `<span style="--av:${avColor(w)}">${esc(initial(w))}</span>`).join('')}</span>` : ''}${pill}`
    : kind === 'photos' ? (upd ? `<span class="cnt">${icClock}${esc(upd)}</span>` : '') : pill
  const meta = c.children?.length ? t('folderMeta', { n: c.count, k: c.children.length }) : t('count', { n: c.count })
  return `<a class="fcard" href="${esc(href)}" data-cat="${esc(cat)}" data-sub="${esc(sub)}">
    <div class="folder k-${kind}${skin.glass ? ' glass' : ''}" style="--fb:${skin.fb};--f1:${skin.f[0]};--f2:${skin.f[1]};--f3:${skin.f[2]}" aria-hidden="true">
      <div class="back"></div>${peek}<div class="front">${front}</div></div>
    <h3>${esc(name)}</h3><p>${esc(meta)}</p></a>`
}

function renderTypes() {
  $('#typeSeg').setAttribute('aria-label', t('filterByType'))
  $('#typeSeg').innerHTML = TYPES.map((ty) => `<button type="button" data-type="${ty}" aria-pressed="${S.type === ty}">${esc(t(`type.${ty}`))}</button>`).join('')
  $('#sheetList').innerHTML = TYPES.map((ty) => `<li><button class="opt" type="button" data-type="${ty}" aria-pressed="${S.type === ty}"><span>${esc(t(`type.${ty}`))}</span></button></li>`).join('')
  $('#filterBtnLabel').textContent = t('typeFilter', { name: t(`type.${S.type}`) })
  $('#viewSeg').setAttribute('aria-label', t('viewSwitch'))
  $('#viewSeg').innerHTML = VIEWS.map((v) => `<button type="button" data-view="${v}" aria-pressed="${S.view === v}" aria-label="${esc(t(`view.${v}`))}" title="${esc(t(`view.${v}`))}">${v === 'grid'
    ? '<svg class="i" viewBox="0 0 24 24"><rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/></svg>'
    : '<svg class="i" viewBox="0 0 24 24"><path d="M4 6.5h16M4 12h16M4 17.5h16"/></svg>'}</button>`).join('')
}
$('#viewSeg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-view]')
  if (!b || b.dataset.view === S.view) return
  S.view = b.dataset.view; store.set(key('view'), S.view); syncUrl(); renderTypes(); renderList()
})
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-type]')
  if (!b || !b.closest('#typeSeg, #sheet')) return
  S.type = b.dataset.type; syncUrl(); closeSheet(); renderHead(); S.items = []; loadList()
})

// ---------- feed ----------
// "waiting to be sorted" only when something will sort it: a model service and a topic tree
const canSort = () => S.cats?.status?.model !== false && !!S.cats?.status?.hasTaxonomy
function itemRow(it, i) {
  const top = byId(it.category), sub = byId(it.subcategory)
  const where = S.cat && !pseudo(S.cat) ? (sub && !S.sub ? nameOf(sub) : '') : top ? (sub ? `${nameOf(top)} / ${nameOf(sub)}` : nameOf(top))
    : it.status === 'done' && !it.categorized_at && it.category_source !== 'manual' && canSort() ? t('waitingSort') : ''
  const status = it.status === 'pending' || it.status === 'processing' ? `<span class="badge warn">${esc(t(`status.${it.status}`))}</span>`
    : it.status === 'failed' ? `<span class="badge bad">${esc(t('status.failed'))}</span>` : ''
  const who = cleanWho(it.author || it.site || '')
  const title = itemTitle(it), isUrl = !it.title && !!it.url
  const sum = it.status === 'failed' ? `<p class="quote err"><span>${esc(it.error || '')}</span></p>` : it.summary ? `<p class="quote"><span>${esc(plain(it.summary).slice(0, 260))}</span></p>` : ''
  const pic = rowPic(it)
  return `<a class="row-link${pic ? ' has-pic' : ''}" href="?item=${encodeURIComponent(it.id)}" data-i="${i}"${S.open?.id === it.id ? ' aria-current="true"' : ''}>
    ${avatar(it)}
    <div class="fr-main">
      <div class="fr-line">${who ? `<span class="who">${esc(who)}</span>` : ''}${glyph(it.type)}${where ? `<span class="where">${esc(where)}</span>` : ''}${status}<time>${fmtTime(it.saved_at)}</time></div>
      <h4 class="title${isUrl ? ' url' : ''}">${esc(title)}</h4>
      ${sum}
      ${(it.tags || []).length ? `<ul class="tags">${it.tags.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    </div>
    ${pic}
  </a>`
}
// a grid tile: an X post's screenshot, a picture, or a text card; layoutGrid places it (grid.js justify)
function tile(it, i) {
  const tl = tileOf(it), title = itemTitle(it), who = cleanWho(it.author || it.site || '')
  const img = (src) => `<img src="${esc(src)}" alt="" loading="lazy" decoding="async">`
  const status = it.status === 'pending' || it.status === 'processing' ? `<span class="t-badge warn">${esc(t(`status.${it.status}`))}</span>`
    : it.status === 'failed' ? `<span class="t-badge bad">${esc(t('status.failed'))}</span>` : ''
  const sum = it.status === 'failed' ? it.error || '' : plain(it.summary).slice(0, 240)
  const body = tl.kind === 'shot' ? img(tl.src)
    : tl.kind === 'picture' ? img(tl.src) + (it.type === 'video' ? `<span class="t-cap">${glyph('video')}<span>${esc(title)}</span></span>` : '')
    : `${tl.src ? `<span class="t-pic">${img(tl.src)}</span>` : ''}<span class="t-body">
        <span class="t-meta">${glyph(it.type)}${who ? `<span>${esc(who)}</span>` : ''}</span>
        <span class="t-title">${esc(title)}</span>${sum ? `<span class="t-sum">${esc(sum)}</span>` : ''}</span>`
  return `<a class="tile t-${tl.kind}" href="?item=${encodeURIComponent(it.id)}" data-i="${i}" data-r="${tl.ratio.toFixed(4)}" aria-label="${esc(title)}"${S.open?.id === it.id ? ' aria-current="true"' : ''}>${body}${status}</a>`
}
function renderList() {
  const el = $('#list')
  if (S.loading) {
    el.dataset.state = 'loading'
    if (S.view === 'grid') { el.innerHTML = `<div class="grid">${[0.8, 1.3, 0.75, 1, 0.9, 1.5, 0.8, 1].map((r) => `<div class="tile sk-tile" data-r="${r}"></div>`).join('')}</div>`; layoutGrid(); return }
    el.innerHTML = Array.from({ length: 5 }, () => '<div class="sk-row"><div class="sk av0"></div><div class="lines"><div class="sk m"></div><div class="sk t"></div><div class="sk q"></div></div></div>').join('')
    return
  }
  if (S.error) {
    el.dataset.state = 'error'
    el.innerHTML = `<div class="blank err"><h2>${esc(t('loadError', { e: S.error }))}</h2><div class="acts"><button class="btn" type="button" data-retry>${esc(t('retry'))}</button></div></div>`
    return
  }
  if (!S.items.length) {
    el.dataset.state = 'empty'
    const msg = S.q || S.tag || S.type ? t('noResults') : S.cat === UNSORTED ? t('emptyUnsorted') : S.cat === RECENT ? t('emptyRecent', { n: RECENT_DAYS }) : S.cat ? t('emptyTopic') : t('emptyLibrary')
    el.innerHTML = `<div class="blank"><h2>${esc(msg)}</h2></div>`
    return
  }
  el.dataset.state = 'filled'
  const limit = S.items.length >= 500 ? `<p class="foot">${esc(t('limitNote'))}</p>` : ''
  if (S.view === 'grid') { el.innerHTML = `<div class="grid">${S.items.map(tile).join('')}</div>${limit}`; layoutGrid(); return }
  const groups = []
  S.items.forEach((it, i) => {
    const k = dayKey(it.saved_at)
    if (!groups.length || groups.at(-1).k !== k) groups.push({ k, iso: it.saved_at, rows: [] })
    groups.at(-1).rows.push(itemRow(it, i))
  })
  el.innerHTML = groups.map((g) => {
    const [a, b] = dayLabel(g.iso)
    return `<section class="day-group"><h3 class="day"><b>${esc(a)}</b>${b ? `<span>${esc(b)}</span>` : ''}</h3>${g.rows.join('')}</section>`
  }).join('') + limit
}
// row height and gap come from the stylesheet (they change at the phone breakpoint)
// setting the height can bring in the page scrollbar and narrow the grid; lay out once more at the new width
function layoutGrid(again = true) {
  const g = $('#list .grid')
  if (!g || !g.clientWidth) return
  const cs = getComputedStyle(g), tiles = $$('.tile', g), width = g.clientWidth
  const { boxes, height } = justify(tiles.map((n) => Number(n.dataset.r) || 1), width,
    { row: parseFloat(cs.getPropertyValue('--row')) || 240, gap: parseFloat(cs.rowGap) || 0 })
  tiles.forEach((n, i) => { const b = boxes[i]; Object.assign(n.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` }) })
  g.style.height = `${height}px`
  if (again && g.clientWidth !== width) layoutGrid(false)
}
let gridWidth = 0
new ResizeObserver(() => { const w = $('#list').clientWidth; if (w !== gridWidth) { gridWidth = w; layoutGrid() } }).observe($('#list'))
$('#list').addEventListener('click', (e) => {
  if (e.target.closest('[data-retry]')) { loadList(); return }
  const a = e.target.closest('[data-i]')
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return
  e.preventDefault()
  const it = S.items[a.dataset.i]
  if (S.view === 'grid' && zoomOf(it)) openZoom(it.id)   // a picture in the grid opens big first
  else route.open(it.id)
})

// ---------- enlarged view (grid): the picture big, then the item's details or the source ----------
// keyed by item id, not position: the list may refresh underneath while it is open
let zoomId = null
function openZoom(id) {
  const it = S.items.find((x) => x.id === id), z = zoomOf(it)
  if (!z) return
  zoomId = id
  const d = $('#zoom'), title = itemTitle(it)
  d.className = `zoom z-${z.kind}`
  d.innerHTML = `<button class="icon-btn zoom-x" type="button" data-zoom-close aria-label="${esc(t('close'))}"><svg class="i" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    <div class="zoom-stage" data-zoom-close><img src="${esc(z.src)}" alt="${esc(title)}"></div>
    <div class="zoom-bar" data-zoom-close>
      <p class="zoom-title" id="zoomTitle">${esc(title)}</p>
      <div class="zoom-acts">
        <button class="btn zoom-detail" type="button" data-zoom-detail>${esc(t('viewDetail'))}</button>
        ${it.url ? `<a class="btn zoom-src" href="${esc(it.url)}" target="_blank" rel="noopener"><span>${esc(t('original'))}</span><span class="addr">${esc(sourceLabel(it.url))}</span><span aria-hidden="true">↗</span></a>` : ''}
      </div>
    </div>`
  if (!d.open) d.showModal()
  d.querySelector('[data-zoom-detail]').focus()
}
function zoomStep(dir) {
  for (let i = S.items.findIndex((x) => x.id === zoomId) + dir; i >= 0 && i < S.items.length; i += dir)
    if (zoomOf(S.items[i])) return openZoom(S.items[i].id)
}
$('#zoom').addEventListener('click', (e) => {
  const d = $('#zoom')
  if (e.target.closest('[data-zoom-detail]')) { d.close(); route.open(zoomId); return }
  // the empty space around the picture and the buttons closes it; the picture and the links do not
  if (e.target === d || e.target.closest('.zoom-x') || e.target.matches('[data-zoom-close]')) d.close()
})
$('#zoom').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); zoomStep(e.key === 'ArrowRight' ? 1 : -1) }
})

// ---------- search & capture ----------
let deb
$('#q').addEventListener('input', (e) => { clearTimeout(deb); deb = setTimeout(() => { S.q = e.target.value.trim(); renderHead(); S.items = []; loadList() }, 250) })
$('#q').addEventListener('keydown', (e) => { if (e.key === 'Enter' && narrow()) closeDrawer() })
function focusSearch() { if (narrow()) openDrawer(); setTimeout(() => { $('#q').focus(); $('#q').select() }, narrow() ? 60 : 0) }
$('#searchBtn').onclick = focusSearch
// one line, or several as [text, isError] pairs (a picture's error in red under a plain summary)
function capMsg(text, err = false) {
  const lines = Array.isArray(text) ? text : text ? [[text, err]] : []
  $('#capMsg').replaceChildren(...lines.map(([line, bad]) => {
    const el = document.createElement('span'); el.textContent = line
    if (bad) el.className = 'err'
    return el
  }))
}
$('#capture').addEventListener('submit', async (e) => {
  e.preventDefault()
  if (sending) return
  if (tray.length) return sendTray()
  const input = $('#capInput').value.trim()
  if (!input) return
  const isUrl = /^https?:\/\/\S+$/i.test(input)
  $('#saveBtn').disabled = true; capMsg(t('submitting'))
  try {
    const r = await post('/api/collect', isUrl ? { url: input } : { text: input })
    capMsg(r.existed ? t('existed') : isUrl ? t('queuedUrl') : t('textKept'))
    $('#capInput').value = ''
    loadList(); loadCats()
  } catch (err) { capMsg(t('saveFailed', { e: err.message }), true) }
  $('#saveBtn').disabled = false
})

// ---------- pictures on the entry box: picked (photo library or camera on a phone), pasted or dropped ----------
// They wait in a tray of thumbnails until the Keep button; the text in the box then becomes their note. Each one is
// kept as its own image item (POST /api/upload), so the app and the AI handle it like any other picture.
// upload.js decides what is sent (as it is, or redrawn as a JPEG within 5 MB); the browser draws it here.
const tray = []   // { key, file, name, state: reading|ready|bad|queued|sending|failed|done, url, blob, type, error, message, progress }
let traySeq = 0, sending = false, readChain = Promise.resolve()
const codec = {
  async decode(file) {
    const src = URL.createObjectURL(file)
    try {
      const el = new Image()
      el.src = src
      await el.decode()
      if (!el.naturalWidth) throw new Error('no size')
      return { width: el.naturalWidth, height: el.naturalHeight, el, close: () => URL.revokeObjectURL(src) }
    } catch (e) { URL.revokeObjectURL(src); throw e }
  },
  encode(img, w, h, quality) {
    const c = document.createElement('canvas')
    c.width = w; c.height = h
    const g = c.getContext('2d')
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h)   // a transparent PNG would turn black as a JPEG
    g.imageSmoothingQuality = 'high'
    g.drawImage(img.el, 0, 0, w, h)
    return new Promise((res) => c.toBlob((b) => { c.width = c.height = 0; res(b) }, 'image/jpeg', quality))
  },
}
const readDataUrl = (blob) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error); fr.readAsDataURL(blob) })
const picError = (p) => p.error ? t(`pic.${p.error}`) : p.message || ''
const icCheck = '<svg class="i" viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>'
const icAlert = '<svg class="i" viewBox="0 0 24 24"><path d="M12 7.5v6M12 16.8v.2"/></svg>'
const icPic = '<svg class="i" viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="14" rx="2.5"/><path d="m4.5 16.5 4.5-4.5 4 4 2.5-2.5 4 4"/></svg>'
const icVid = '<svg class="i" viewBox="0 0 24 24"><rect x="3.5" y="5.5" width="17" height="13" rx="2.5"/><path d="M10.5 9.3v5.4l4.4-2.7z" fill="currentColor"/></svg>'

function capPlaceholder() {
  const phone = matchMedia('(max-width: 640px)').matches
  $('#capInput').placeholder = t(tray.length ? 'captureNote' : phone ? 'captureShort' : 'capture')
}
// pictures and videos; a video is sent as it is (in pieces), so it is ready at once
function addPictures(list) {
  if (sending) return
  const files = [...(list || [])]
  const media = files.filter((f) => looksLikeVideo(f) || looksLikeImage(f)), skipped = files.filter((f) => !looksLikeVideo(f) && !looksLikeImage(f))
  const take = media.slice(0, Math.max(0, MAX_FILES - tray.length))
  const notes = []
  if (skipped.length) notes.push(t('notPictures', { names: skipped.map((f) => f.name).join(', ') }))
  if (media.length > take.length) notes.push(t('tooManyPictures', { n: MAX_FILES }))
  for (const file of take) {
    if (looksLikeVideo(file)) {
      const plan = planVideo(file)
      tray.push({ key: ++traySeq, file, name: file.name || 'video', kind: 'video', progress: 0,
        state: plan.action === 'keep' ? 'ready' : 'bad', error: plan.reason || null, url: URL.createObjectURL(file) })
      continue
    }
    const p = { key: ++traySeq, file, name: file.name || 'image', state: 'reading', progress: 0 }
    tray.push(p)
    // one at a time: a phone decoding several large photos at once can run out of memory
    readChain = readChain.then(async () => {
      if (!tray.includes(p)) return
      const r = await prepareImage(file, codec).catch(() => ({ error: 'unreadable' }))
      if (!tray.includes(p)) return
      if (r.error) Object.assign(p, { state: 'bad', error: r.error })
      else Object.assign(p, { state: 'ready', blob: r.blob, type: r.type, shrunk: r.shrunk })
      p.url = URL.createObjectURL(p.blob || file)
      renderTray(); trayMsg()
    })
  }
  renderTray(); trayMsg(notes)
}
function renderTray() {
  const el = $('#capTray')
  el.hidden = !tray.length
  $('#capture').classList.toggle('has-tray', tray.length > 0)
  el.innerHTML = tray.map((p, i) => `<li class="thumb${p.kind === 'video' ? ' is-video' : ''}" data-key="${p.key}" data-state="${p.state}" title="${esc(p.error || p.message ? t('picError', { name: p.name, e: picError(p) }) : p.name)}">
      ${p.kind === 'video' ? `<video src="${p.url}#t=0.1" muted playsinline preload="metadata" aria-hidden="true"></video><span class="th-ph" aria-hidden="true">${icVid}</span>`
        : `${p.url ? `<img src="${p.url}" alt="${esc(p.name)}">` : ''}<span class="th-ph" aria-hidden="true">${icPic}</span>`}
      <span class="th-ov" aria-hidden="true">${p.state === 'done' ? icCheck : p.state === 'bad' || p.state === 'failed' ? icAlert : ''}</span>
      ${p.kind === 'video' ? `<span class="th-tag">${esc(fmtBytes(p.file.size))}</span>` : p.shrunk ? `<span class="th-tag">${esc(t('picShrunk'))}</span>` : ''}
      <span class="th-bar" style="--p:${p.progress || 0}"></span>
      <button class="th-x" type="button" data-remove="${p.key}" aria-label="${esc(t('removePicture', { n: i + 1 }))}"${sending ? ' disabled' : ''}><svg class="i" viewBox="0 0 24 24"><path d="M7 7l10 10M17 7 7 17"/></svg></button>
    </li>`).join('')
  // a format this browser cannot draw (HEIC outside Safari) keeps the placeholder icon
  $$('img, video', el).forEach((img) => img.addEventListener('error', () => img.remove(), { once: true }))
  capPlaceholder()
}
function trayMsg(notes = []) {
  const lines = notes.map((n) => [n, true])
  const ready = tray.filter((p) => p.state === 'ready')
  if (tray.some((p) => p.state === 'reading')) lines.push([t('trayPreparing')])
  else if (ready.length) {
    const size = fmtBytes(ready.reduce((a, p) => a + (p.blob || p.file).size, 0)), v = ready.filter((p) => p.kind === 'video').length
    lines.push([v ? t('trayVideos', { n: ready.length, v, size }) : t('traySummary', { n: ready.length, size })])
  }
  for (const p of tray.filter((x) => x.state === 'bad' || x.state === 'failed')) lines.push([t('picError', { name: p.name, e: picError(p) }), true])
  capMsg(lines)
}
function setBusy(on) {
  sending = on
  $('#saveBtn').disabled = on; $('#capFile').disabled = on
  $$('#capTray [data-remove]').forEach((b) => { b.disabled = on })
}
async function sendTray() {
  if (tray.some((p) => p.state === 'reading')) return trayMsg()
  const todo = tray.filter((p) => p.state === 'ready' || p.state === 'failed')
  if (!todo.length) return capMsg(t('picturesNoneReady'), true)
  const note = $('#capInput').value.trim() || null
  setBusy(true)
  for (const p of todo) p.state = 'queued'
  let ok = 0, existed = 0, okVideos = 0
  for (const [i, p] of todo.entries()) {
    Object.assign(p, { state: 'sending', progress: 0, error: null, message: null })
    renderTray()
    const show = (f) => {
      p.progress = f; $(`#capTray [data-key="${p.key}"] .th-bar`)?.style.setProperty('--p', f)
      capMsg(p.kind === 'video' ? t('uploadingVideo', { i: i + 1, n: todo.length, pct: Math.round(f * 100) })
        : t('uploadingN', { i: i + 1, n: todo.length, pct: Math.round(f * 100) }))
    }
    show(0)
    try {
      if (p.kind === 'video') { await sendVideo(p, note, show); okVideos++ }
      else {
        const dataUrl = withType(await readDataUrl(p.blob), p.type)
        const r = await sendPicture(XMLHttpRequest, { dataUrl, note }, show)
        if (r.existed) existed++
      }
      p.state = 'done'; ok++
    } catch (err) { Object.assign(p, { state: 'failed', error: err.network ? 'network' : null, message: err.message }) }
    renderTray()
  }
  setBusy(false)
  if (ok) { loadList(); loadCats() }
  const failed = todo.filter((p) => p.state === 'failed')
  const bad = tray.filter((p) => p.state === 'bad')
  if (!failed.length) $('#capInput').value = ''
  const lines = [[failed.length ? t('picturesSomeFailed', { ok, bad: failed.length }) : okVideos === ok ? t('videosKept', { n: ok }) : t('picturesKept', { n: ok }), failed.length > 0]]
  if (okVideos && okVideos < ok && !failed.length) lines.push([t('videosKept', { n: okVideos })])
  if (existed) lines.push([t('picturesAlready', { n: existed })])
  for (const p of [...failed, ...bad]) lines.push([t('picError', { name: p.name, e: picError(p) }), true])
  capMsg(lines)
  // show the ticks for a moment, then clear the kept ones; failed ones stay for another try
  setTimeout(() => {
    for (const p of tray.filter((x) => x.state === 'done')) { URL.revokeObjectURL(p.url); tray.splice(tray.indexOf(p), 1) }
    renderTray()
  }, 1200)
}
// One video: the item and its upload are made on the server first; the bytes then go in pieces.
// A retry continues the same upload.
async function sendVideo(p, note, show) {
  if (!p.vid) {
    const r = await post('/api/videos/upload', { name: p.name, type: p.file.type || '', size: p.file.size, note })
    p.vid = r.data.video.id
  }
  await uploadVideo({ XHR: XMLHttpRequest, file: p.file, url: `/api/videos/${p.vid}/upload`, onProgress: show })
  await post(`/api/videos/${p.vid}/upload/done`, {})
}
$('#capTray').addEventListener('click', (e) => {
  const b = e.target.closest('[data-remove]')
  if (!b || sending) return
  const i = tray.findIndex((p) => p.key === Number(b.dataset.remove))
  if (i < 0) return
  const [p] = tray.splice(i, 1)
  if (p.url) URL.revokeObjectURL(p.url)
  renderTray(); trayMsg()
  // keep the focus in the tray (or back in the box) for keyboard and screen reader users
  ;($(`#capTray [data-remove]`, document) || $('#capInput')).focus()
})
// no script opens the picker: the file input lies over the "+" and takes the tap itself (see app.css .cap-add)
$('#capFile').addEventListener('change', (e) => { addPictures(e.target.files); e.target.value = '' })
$('#capField').addEventListener('click', (e) => { if (e.target === e.currentTarget) $('#capInput').focus() })
document.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files || [])]
  // some browsers list a pasted picture only under items
  if (!files.length) for (const it of e.clipboardData?.items || []) if (it.kind === 'file') { const f = it.getAsFile(); if (f) files.push(f) }
  const pics = files.filter((f) => /^(image|video)\//.test(f.type))
  if (pics.length) { e.preventDefault(); addPictures(pics) }
})
const dragsFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files')
document.addEventListener('dragover', (e) => {
  if (!dragsFiles(e)) return
  e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; $('#capField').classList.add('drop')
})
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('#capField').classList.remove('drop') })
document.addEventListener('drop', (e) => {
  $('#capField').classList.remove('drop')
  if (!dragsFiles(e)) return
  e.preventDefault(); addPictures(e.dataTransfer.files)
})
window.addEventListener('beforeunload', (e) => { if (sending) { e.preventDefault(); e.returnValue = '' } })

// ---------- reading panel ----------
const reader = $('#reader')
const route = itemRoute({
  location, history, window,
  load: async (id) => {
    const [r, h] = await Promise.all([api(`/api/items/${encodeURIComponent(id)}`), api(`/api/items/${encodeURIComponent(id)}/highlights`).catch(() => ({ data: [] }))])
    return { ...r.data, _highlights: h.data || [] }
  },
  show: (item) => { S.open = item; S.highlights = item._highlights || []; renderReader(); openReader() },
  hide: () => { S.open = null; closeReader() },
})
function openReader() {
  reader.classList.add('open'); reader.inert = false
  $('#scrim').classList.add('on')
  $$('#list [data-i]').forEach((a) => S.items[a.dataset.i]?.id === S.open?.id ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current'))
}
function closeReader() {
  killFloat()
  clearTimeout(vPoll)
  $$('#rBody video').forEach((v) => v.pause())
  reader.classList.remove('open'); reader.inert = true
  if (!$('#side').classList.contains('open') && !$('#sheet').classList.contains('open')) $('#scrim').classList.remove('on')
  $$('#list [aria-current]').forEach((a) => a.removeAttribute('aria-current'))
}
$$('[data-close-reader]').forEach((b) => b.onclick = () => route.close())

function categorySelect(it) {
  const tops = S.cats?.categories || []
  const val = it.category ? (it.subcategory ? `${it.category}|${it.subcategory}` : it.category) : ''
  const opt = (v, label) => `<option value="${esc(v)}"${v === val ? ' selected' : ''}>${esc(label)}</option>`
  return `<select id="rCat">${opt('', t('noTopic'))}${tops.map((top) => top.children.length
    ? `<optgroup label="${esc(nameOf(top))}">${opt(top.id, nameOf(top))}${top.children.map((k) => opt(`${top.id}|${k.id}`, nameOf(k))).join('')}</optgroup>`
    : opt(top.id, nameOf(top))).join('')}</select>`
}
function modeLabel(it) {
  if (it.category_source === 'manual') return t('manual')
  if (it.status === 'done' && !it.categorized_at) return canSort() ? t('waitingSort') : ''
  return it.category ? t('aiSorted') : ''
}

function renderReader() {
  const it = S.open
  if (!it) return
  if (it.loadError) {
    $('#rBody').innerHTML = `<h2 id="rTitle">${esc(t('cantOpen'))}</h2><p class="r-note">${esc(it.loadError.message || String(it.loadError))}</p>`
    $('#rActions').innerHTML = `<button class="btn end" type="button" data-close-reader>${esc(t('close'))}</button>`
    $('#rActions [data-close-reader]').onclick = () => route.close()
    $('#rPos').textContent = ''
    return
  }
  const archives = it.archives || []
  const latest = archives[0], snap = archives.find((a) => a.status === 'done')
  // a saved copy of the video: the times jump the player here; else (YouTube) they open the original at that time
  const localVideo = (it.videos || []).some((v) => v.src)
  const jumpBase = localVideo ? '#t=' : it.type === 'video' && /youtu/.test(it.url || '') ? `${it.url}${it.url.includes('?') ? '&' : '?'}t=` : ''
  const status = it.status !== 'done'
    ? `<span class="badge ${it.status === 'failed' ? 'bad' : 'warn'}">${esc(t(`status.${it.status}`))}</span>${it.error ? ` ${esc(it.error)}` : ''}`
    : it.error ? esc(it.error) : ''
  const links = [
    it.url ? `<a href="${esc(it.url)}" target="_blank" rel="noopener">${esc(t('original'))} ↗</a>` : '',
    snap ? `<a href="/archive/${snap.id}" target="_blank" rel="noopener noreferrer" title="${esc(`${fmtDateTime(snap.captured_at)} · ${fmtSize(snap.bytes)}${snap.degraded ? ' · ' + t(`degraded.${snap.degraded}`) : ''}`)}">${esc(t('snapshot'))} ↗</a>` : '',
    it.media?.pdf ? `<a href="${esc(it.media.pdf)}" target="_blank" rel="noopener">PDF ↗</a>` : '',
  ].filter(Boolean).join('')
  const meta = [
    it.author ? [t('author'), esc(it.author)] : null,
    it.site ? [t('site'), esc(it.site)] : null,
    it.published_at ? [t('publishedLabel'), esc(it.published_at.slice(0, 10))] : null,
    [t('savedLabel'), esc(fmtDateTime(it.saved_at))],
    links ? [t('links'), links] : null,
    latest && latest.status !== 'done' ? [t('archive'), `<span class="${latest.status === 'failed' ? 'bad' : ''}">${esc(t(`arch.${latest.status}`))}${latest.error ? ` · ${esc(latest.error)}` : ''}</span>`] : null,
  ].filter(Boolean)
  // what the app could not get, said plainly (no downloader, a cut post, no model)
  const notes = [...(it.media?.notes || []).map(noteText), it.status === 'done' && !it.summary && it.ai_error ? aiText(it.ai_error) : ''].filter(Boolean)
  const pics = it.type === 'image' || (it.type === 'x' && !localVideo) ? (it.media?.images || []) : []
  $('#rBody').innerHTML = `
    <p class="r-status">${status}</p>
    <h2 id="rTitle">${esc(itemTitle(it))}</h2>
    <dl class="r-meta">${meta.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>
    <div class="r-cat">
      <label for="rCat">${esc(t('topic'))}</label>${categorySelect(it)}
      <span class="mode">${esc(modeLabel(it))}</span>
      ${it.category_source === 'manual' ? `<button class="tbtn" type="button" data-back-to-ai>${esc(t('backToAi'))}</button>` : ''}
    </div>
    ${notes.length ? `<ul class="r-notes">${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    ${it.note ? `<section class="r-sec"><h3>${esc(t('note'))}</h3><p class="prose">${esc(it.note)}</p></section>` : ''}
    ${pics.length ? `<div class="r-pics">${pics.map((src) => `<a href="${esc(src)}" target="_blank" rel="noopener"><img src="${esc(src)}" alt="" loading="lazy"></a>`).join('')}</div>` : ''}
    ${it.summary ? `<section class="r-sec"><h3>${esc(t('summary'))}</h3><div class="prose md">${localVideo ? seekLinks(renderMd(it.summary)) : renderMd(it.summary)}</div></section>` : ''}
    ${(it.videos || []).map((v, i, all) => videoSection(it, v, i, all.length)).join('')}
    ${it.content ? `<section class="r-sec"><div class="ft-head"><h3>${esc(t(it.type === 'video' ? 'description' : it.type === 'x' ? 'post' : 'fulltext'))}</h3><span class="ft-hint">${esc(t('selectToHighlight'))}</span></div>
      <div class="prose md fulltext" data-hl-root>${renderMd(it.content, { jumpBase })}</div></section>` : ''}
    ${(it.tags || []).length ? `<ul class="tags r-tags">${it.tags.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}`
  const busy = latest && (latest.status === 'pending' || latest.status === 'processing')
  $('#rActions').innerHTML = `
    ${it.type === 'webpage' && it.url ? `<button class="tbtn" type="button" data-archive ${busy ? 'disabled' : ''}><svg class="i" viewBox="0 0 24 24"><path d="M5 12a7 7 0 1 0 2-5M5 4v4h4"/></svg><span>${esc(busy ? t(`arch.${latest.status}`) : archives.length ? t('rearchive') : t('archive'))}</span></button>` : ''}
    ${it.status === 'failed' && it.url ? `<button class="tbtn" type="button" data-refetch>${esc(t('retry'))}</button>` : ''}
    ${it.status === 'done' && !it.summary && it.ai_error && it.ai_error !== 'no_model' ? `<button class="tbtn" type="button" data-reanalyze>${esc(t('summarize'))}</button>` : ''}
    <span class="del-wrap"><button class="tbtn danger" type="button" data-del>${esc(t('remove'))}</button></span>
    <span class="r-msg" id="rMsg" aria-live="polite"></span>
    <button class="btn end" type="button" data-close-reader>${esc(t('close'))}</button>`
  $('#rActions [data-close-reader]').onclick = () => route.close()
  wireReader(it)
  wireVideos(it)
  pollOpen(it)
  renderPos()
  $('#rScroll').scrollTop = 0
}
// notes the server writes in English; the known ones are said in the page's language
const NOTE_KEYS = [[/^video file not downloaded: yt-dlp/, 'note.noYtdlp'], [/^long post:/, 'note.longPost'], [/^little readable text/, 'note.needsBrowser'],
  [/^no readable text found/, 'note.noText'], [/^PDF kept as a file/, 'note.pdf']]
function noteText(n) { const hit = NOTE_KEYS.find(([re]) => re.test(n)); return hit ? t(hit[1]) : n }
function aiText(code) { return code === 'no_model' ? t('ai.noModel') : code === 'nothing_to_read' ? t('ai.nothing') : t('ai.failed', { e: code.replace(/^model: /, '') }) }

// ---------- videos in the reader: the saved file and its poster, or why there is none ----------
const VBUSY = ['uploading', 'pending', 'processing']
function videoState(v) {
  if (v.status === 'processing') return t(v.source === 'upload' ? 'v.finishing' : 'v.downloading')
  if (v.status === 'failed') return t('v.failed', { e: v.error || '' })
  if (v.status === 'skipped') return t('v.skipped')
  if (v.status === 'uploading' || v.status === 'pending') return t(`v.${v.status}`)
  return ''
}
// [MM:SS] anywhere in a rendered summary → a link that jumps the player
const seekLinks = (html) => html.replace(/\[(\d{1,3}):(\d{2})\]/g, (m, mm, ss) => `<a class="ts" href="#t=${Number(mm) * 60 + Number(ss)}s">${mm}:${ss}</a>`)
function videoSection(it, v, i, n) {
  const state = videoState(v)
  const meta = [v.width && v.height ? `${v.width}×${v.height}` : '', v.duration ? stamp(v.duration) : '', v.bytes ? fmtSize(v.bytes) : ''].filter(Boolean).join(' · ')
  return `<section class="r-sec r-video" data-video="${v.id}">
    <div class="ft-head"><h3>${esc(n > 1 ? t('videoN', { i: i + 1, n }) : t('video'))}</h3>${state ? `<span class="v-state${v.status === 'failed' ? ' bad' : VBUSY.includes(v.status) ? ' busy' : ''}">${esc(state)}</span>` : ''}</div>
    ${v.src ? `<div class="v-player"><video controls playsinline preload="metadata" src="${esc(v.src)}"${v.poster ? ` poster="${esc(v.poster)}"` : ''}${v.width && v.height ? ` style="aspect-ratio:${v.width}/${v.height}"` : ''}></video></div>
      <p class="v-meta"><span class="num">${esc(meta)}</span> · <a href="${esc(v.src)}" download>${esc(t('download'))}</a></p>`
      : v.poster ? `<div class="v-player"><img src="${esc(v.poster)}" alt=""></div>` : ''}
    ${v.status === 'failed' || (v.status === 'skipped' && v.source !== 'upload') ? `<button class="tbtn" type="button" data-vretry="${v.id}">${esc(t('retry'))}</button>` : ''}
  </section>`
}
function wireVideos(it) {
  $$('[data-vretry]').forEach((b) => b.onclick = async () => {
    b.disabled = true
    try { await post(`/api/videos/${b.dataset.vretry}/retry`, {}); toast(t('videoRetried')); refreshOpen(it.id) }
    catch (err) { b.disabled = false; $('#rMsg').textContent = err.message }
  })
}
async function refreshOpen(id) {
  try {
    const r = await api(`/api/items/${encodeURIComponent(id)}`)
    if (S.open?.id !== id) return
    const top = $('#rScroll').scrollTop
    Object.assign(S.open, r.data); renderReader(); $('#rScroll').scrollTop = top
  } catch {}
}
// while the item, its snapshot or a video is still being worked on, look again every few seconds (not while a video plays)
let vPoll = null
function pollOpen(it) {
  clearTimeout(vPoll)
  const busy = (x) => x.status === 'pending' || x.status === 'processing' || (x.videos || []).some((v) => VBUSY.includes(v.status))
    || (x.archives || []).some((a) => a.status === 'pending' || a.status === 'processing')
  if (!busy(it)) return
  const sig = (x) => JSON.stringify([x.status, x.summary, x.media, (x.videos || []).map((v) => [v.id, v.status, v.stored_at, v.poster]), (x.archives || []).map((a) => [a.id, a.status])])
  vPoll = setTimeout(async () => {
    if (S.open?.id !== it.id) return
    try {
      const r = await api(`/api/items/${encodeURIComponent(it.id)}`)
      if (S.open?.id !== it.id) return
      if (sig(r.data) !== sig(S.open) && !$$('#rBody video').some((el) => !el.paused)) {
        const top = $('#rScroll').scrollTop
        Object.assign(S.open, r.data); renderReader(); $('#rScroll').scrollTop = top
        return
      }
    } catch {}
    pollOpen(S.open)
  }, 4000)
}
// a time (summary, description) → the player of that section (or the first one) jumps there
$('#rBody').addEventListener('click', (e) => {
  const a = e.target.closest('[data-seek], a.ts[href^="#t="]')
  if (!a) return
  const sec = a.dataset.seek != null ? Number(a.dataset.seek) : seekOf(a.getAttribute('href'))
  const video = a.closest('.r-video')?.querySelector('video') || $('#rBody video')
  if (sec == null || !video) return
  e.preventDefault()
  video.currentTime = sec
  video.play().catch(() => {})
  video.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
})
// where the open item sits in the list (the list may arrive after a direct ?item= load)
function renderPos() {
  const i = S.open && !S.open.loadError ? S.items.findIndex((x) => x.id === S.open.id) : -1
  $('#rPos').textContent = i >= 0 ? `${i + 1} / ${S.items.length}` : ''
  $('#rPrev').disabled = i <= 0; $('#rNext').disabled = i < 0 || i >= S.items.length - 1
}

function step(d) {
  const i = S.items.findIndex((x) => x.id === S.open?.id)
  const next = S.items[i + d]
  if (i >= 0 && next) route.open(next.id)
}
$('#rPrev').onclick = () => step(-1)
$('#rNext').onclick = () => step(1)

function wireReader(it) {
  const id = it.id, enc = encodeURIComponent(id)
  $('#rCat').onchange = async (e) => {
    const [category, subcategory] = e.target.value ? e.target.value.split('|') : [null, null]
    try {
      const r = await post(`/api/items/${enc}/category`, { category, subcategory: subcategory || null })
      Object.assign(S.open, r.data)
      toast(t('moved', { name: subcategory ? nameOf(byId(subcategory)) : category ? nameOf(byId(category)) : t('noTopic') }))
      renderReader(); loadCats(); loadList()
    } catch (err) { $('#rMsg').textContent = err.message }
  }
  const back = $('[data-back-to-ai]')
  if (back) back.onclick = async () => {
    try {
      const r = await post(`/api/items/${enc}/category`, { auto: true })
      Object.assign(S.open, r.data); renderReader(); loadCats()
    } catch (err) { $('#rMsg').textContent = err.message }
  }
  const ar = $('[data-archive]')
  if (ar) ar.onclick = async () => {
    ar.disabled = true
    try { await post(`/api/items/${enc}/archive`, {}); ar.querySelector('span').textContent = t('arch.pending'); setTimeout(() => refreshOpen(id), 3000) }
    catch (err) { ar.disabled = false; $('#rMsg').textContent = t('archiveFailed', { e: err.message }) }
  }
  const rf = $('[data-refetch]')
  if (rf) rf.onclick = async () => {
    rf.disabled = true
    try { await post(`/api/items/${enc}/retry`, {}); refreshOpen(id); loadList() } catch (err) { rf.disabled = false; $('#rMsg').textContent = err.message }
  }
  const ra = $('[data-reanalyze]')
  if (ra) ra.onclick = async () => {
    ra.disabled = true
    try { await post(`/api/items/${enc}/analyze`, {}); toast(t('summarizing')); setTimeout(() => refreshOpen(id), 4000) } catch (err) { ra.disabled = false; $('#rMsg').textContent = err.message }
  }
  $('[data-del]').onclick = () => {
    const wrap = $('#rActions .del-wrap')
    wrap.innerHTML = `<span class="confirm">${esc(t('deleteConfirm'))}
      <button class="tbtn danger" type="button" data-del-yes>${esc(t('remove'))}</button>
      <button class="tbtn" type="button" data-del-no>${esc(t('cancel'))}</button></span>`
    wrap.querySelector('[data-del-no]').onclick = () => renderReader()
    wrap.querySelector('[data-del-yes]').onclick = async () => {
      try { await api(`/api/items/${enc}`, { method: 'DELETE' }); route.close(); loadList(); loadCats() }
      catch (err) { $('#rMsg').textContent = err.message }
    }
  }

  // highlights: selection bar → save; click a mark → comment / remove
  const root = $('[data-hl-root]')
  if (!root) return
  Annotate.apply(root, S.highlights)
  const refresh = async () => {
    S.highlights = (await api(`/api/items/${enc}/highlights`).catch(() => ({ data: S.highlights }))).data
    Annotate.clear(root); Annotate.apply(root, S.highlights)
  }
  root.addEventListener('mouseup', () => setTimeout(() => {
    killFloat()
    const cap = Annotate.capture(root)
    if (!cap) return
    const rect = getSelection().getRangeAt(0).getBoundingClientRect()
    const bar = document.createElement('div')
    bar.className = 'hl-bar'
    bar.innerHTML = `<button type="button" data-s>${esc(t('highlight'))}</button><button type="button" data-n>${esc(t('highlightNote'))}</button>`
    document.body.appendChild(bar)
    bar.style.left = Math.max(8, Math.min(rect.left, innerWidth - bar.offsetWidth - 12)) + 'px'
    bar.style.top = Math.max(8, rect.top - bar.offsetHeight - 8) + 'px'
    const save = async (note) => {
      await post(`/api/items/${enc}/highlights`, { ...cap, note })
      killFloat(); getSelection().removeAllRanges(); refresh()
    }
    bar.querySelector('[data-s]').onclick = () => save(null)
    bar.querySelector('[data-n]').onclick = () => { killFloat(); notePop(rect, cap.quote, '', save) }
  }))
  root.addEventListener('click', (e) => {
    const mk = e.target.closest('mark[data-hl]')
    const hl = mk && S.highlights.find((h) => String(h.id) === mk.dataset.hl)
    if (!hl) return
    killFloat()
    notePop(mk.getBoundingClientRect(), hl.quote, hl.note || '',
      async (note) => { await post(`/api/highlights/${hl.id}`, { note }); refresh() },
      async () => { await api(`/api/highlights/${hl.id}`, { method: 'DELETE' }); refresh() })
  })
}
const killFloat = () => $$('.hl-bar, .hl-pop').forEach((n) => n.remove())
$('#rScroll').addEventListener('scroll', killFloat)

function notePop(rect, quote, note, onSave, onDel) {
  killFloat()
  const p = document.createElement('div')
  p.className = 'hl-pop'
  p.innerHTML = `<div class="quote"><span>${esc(quote)}</span></div>
    <textarea placeholder="${esc(t('notePlaceholder'))}">${esc(note)}</textarea>
    <div class="row">${onDel ? `<button type="button" class="tbtn danger" data-del>${esc(t('removeHighlight'))}</button>` : ''}
      <button type="button" class="btn" data-cancel>${esc(t('cancel'))}</button><button type="button" class="btn btn-primary" data-ok>${esc(t('saveNote'))}</button></div>`
  document.body.appendChild(p)
  p.style.left = Math.max(8, Math.min(rect.left, innerWidth - p.offsetWidth - 12)) + 'px'
  p.style.top = Math.max(8, Math.min(rect.bottom + 8, innerHeight - p.offsetHeight - 12)) + 'px'
  p.querySelector('[data-cancel]').onclick = () => p.remove()
  p.querySelector('[data-ok]').onclick = () => { onSave(p.querySelector('textarea').value.trim() || null); p.remove() }
  if (onDel) p.querySelector('[data-del]').onclick = () => {
    const d = p.querySelector('[data-del]')
    if (d.dataset.sure) { onDel(); p.remove() } else { d.dataset.sure = '1'; d.textContent = t('removeHighlightConfirm') }
  }
  p.querySelector('textarea').focus()
}

// ---------- dialog, toast, drawer, sheet ----------
function confirmDialog({ text, hint = false, onGo }) {
  const d = $('#dlg')
  d.innerHTML = `<form method="dialog">
    <p>${esc(text)}</p>
    ${hint ? `<label class="dlg-field"><span>${esc(t('hintLabel'))}</span><input name="hint" type="text" placeholder="${esc(t('hintPlaceholder'))}"></label>` : ''}
    <p class="dlg-err" aria-live="polite"></p>
    <div class="dlg-acts"><button class="btn" value="cancel" type="submit">${esc(t('cancel'))}</button><button class="btn btn-primary" value="go" type="submit" data-go>${esc(t('go'))}</button></div>
  </form>`
  d.querySelector('[data-go]').onclick = async (e) => {
    e.preventDefault()
    e.target.disabled = true
    try { await onGo(d.querySelector('[name=hint]')?.value.trim() || ''); d.close() }
    catch (err) { d.querySelector('.dlg-err').textContent = err.message; e.target.disabled = false }
  }
  d.showModal()
  ;(d.querySelector('[name=hint]') || d.querySelector('[data-go]')).focus()
}
function toast(text) {
  const el = $('#toast')
  $('#toastText').textContent = text
  el.classList.add('show')
  clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('show'), 2600)
}
function openDrawer() { $('#side').classList.add('open'); $('#scrim').classList.add('on'); $('#menuBtn').setAttribute('aria-expanded', 'true') }
function closeDrawer() {
  $('#side').classList.remove('open'); $('#menuBtn').setAttribute('aria-expanded', 'false')
  if (!S.open && !$('#sheet').classList.contains('open')) $('#scrim').classList.remove('on')
}
function openSheet() { const s = $('#sheet'); s.classList.add('open'); s.inert = false; $('#scrim').classList.add('on'); $('#filterBtn').setAttribute('aria-expanded', 'true') }
function closeSheet() {
  const s = $('#sheet'); s.classList.remove('open'); s.inert = true; $('#filterBtn').setAttribute('aria-expanded', 'false')
  if (!S.open && !$('#side').classList.contains('open')) $('#scrim').classList.remove('on')
}
$('#menuBtn').onclick = openDrawer
$('#sideClose').onclick = closeDrawer
$('#filterBtn').onclick = openSheet
$('#scrim').onclick = () => {
  if ($('#sheet').classList.contains('open')) closeSheet()
  else if ($('#side').classList.contains('open')) closeDrawer()
  else if (S.open) route.close()
}
document.addEventListener('keydown', (e) => {
  const modal = $('#dlg').open || $('#zoom').open   // a dialog handles its own keys (Escape closes it)
  if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey) && !modal) { e.preventDefault(); focusSearch(); return }
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || modal
  if (e.key === 'Escape' && !modal) {
    if ($('.hl-pop, .hl-bar')) killFloat()
    else if ($('#sheet').classList.contains('open')) closeSheet()
    else if ($('#side').classList.contains('open')) closeDrawer()
    else if (S.open) route.close()
  }
  if (typing) return
  if (e.key === '/') { e.preventDefault(); focusSearch() }
  if (S.open && (e.key === 'j' || e.key === 'ArrowDown') && !e.metaKey && !e.ctrlKey) { e.preventDefault(); step(1) }
  if (S.open && (e.key === 'k' || e.key === 'ArrowUp') && !e.metaKey && !e.ctrlKey) { e.preventDefault(); step(-1) }
})

function renderAll() { renderSide(); renderHead(); renderList() }

matchMedia('(max-width: 640px)').addEventListener('change', applyStatic)
applyStatic()
renderAll()
loadCats()
loadList()
route.restore()
