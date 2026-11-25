// Grid view: what each tile shows, and where it sits; the list view's thumbnails reuse the same picture. Pure, so grid.test.js checks it.
// Web pages show the first screen of their snapshot (media.shot, sized in CSS pixels, when a local browser took one);
// pictures and videos show their picture; everything else is a text card (with its first picture when it has one).
export const RATIO_MIN = 0.42   // taller posts show their top part
export const RATIO_MAX = 2.4
export const CARD_RATIO = 0.8   // text cards, and pictures whose size is unknown use fixed shapes

const clamp = (r) => Math.min(RATIO_MAX, Math.max(RATIO_MIN, r))

export function tileOf(it) {
  const m = it.media || {}
  const shot = m.shot
  // a webpage's first screen is a picture of the page, shown and enlarged like any other picture
  if (shot?.url && shot.w > 0 && shot.h > 0) return { kind: it.type === 'x' ? 'shot' : 'picture', src: shot.url, ratio: clamp(shot.w / shot.h) }
  const pic = Array.isArray(m.images) ? m.images[0] : null
  // a video shows its own thumbnail or poster (kept locally), at the video's shape when known
  if (it.type === 'video' && pic) return { kind: 'picture', src: pic, ratio: m.width > 0 && m.height > 0 ? clamp(m.width / m.height) : 16 / 9 }
  if (pic && (it.type === 'image' || m.screenshot)) return { kind: 'picture', src: pic, ratio: 1 }
  return { kind: 'card', src: pic || null, ratio: CARD_RATIO }
}

// List view: each row shows the grid tile's picture as a small fixed-size thumbnail at its side.
// Screenshots (a page's first screen) show their top.
// Nothing to show → null, and the row keeps its full width.
export function thumbOf(it = {}) {
  const tl = tileOf(it || {})
  if (!tl.src) return null
  const crop = tl.src === it.media?.shot?.url ? 'top' : ''
  return { src: tl.src, crop }
}

const attr = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

// The thumbnail's markup ('' without one). The box has a fixed size in app.css, and the image loads lazily inside it,
// so the list never moves while pictures arrive.
export function rowPic(it) {
  const p = thumbOf(it)
  return p ? `<span class="fr-pic${p.crop ? ` ${p.crop}` : ''}" aria-hidden="true"><img src="${attr(p.src)}" alt="" width="168" height="112" loading="lazy" decoding="async"></span>` : ''
}

// Justified rows: tiles keep their shape, every row fills the width and shares one height. A row breaks where its
// height lands closest to the target, with or without the tile that would push it below; the last row keeps the target.
// → { boxes: [{x, y, w, h}] in tile order, height of the whole grid }
export function justify(ratios, width, { row = 240, gap = 14 } = {}) {
  const boxes = []
  let y = 0, start = 0
  const place = (from, to, h) => {
    let x = 0
    for (let i = from; i <= to; i++) { const w = ratios[i] * h; boxes.push({ x, y, w, h }); x += w + gap }
    y += h + gap
  }
  while (start < ratios.length) {
    let sum = 0, end = start, h = Infinity, prev = Infinity
    for (; end < ratios.length; end++) {
      prev = h
      sum += ratios[end]
      h = (width - gap * (end - start)) / sum
      if (h <= row) break
    }
    if (end === ratios.length) { place(start, end - 1, row); break }           // the rest fits at the target height
    if (end > start && Math.abs(prev - row) < Math.abs(h - row)) { end--; h = prev }
    place(start, end, h)
    start = end + 1
  }
  return { boxes, height: Math.max(0, y - gap) }
}

// The enlarged view: screenshots and pictures open big; text cards have nothing to enlarge and open their details.
export function zoomOf(it) {
  const tl = tileOf(it || {})
  return tl.kind === 'shot' || tl.kind === 'picture' ? tl : null
}

// A source link's visible address: the host without www, then the path and query.
export function sourceLabel(url) {
  try {
    const u = new URL(url)
    return u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/$/, '') + u.search
  } catch { return String(url || '') }
}
