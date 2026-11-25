import { expect, test } from 'bun:test'
import { tileOf, justify, zoomOf, sourceLabel, thumbOf, rowPic, RATIO_MIN, RATIO_MAX, CARD_RATIO } from './grid.js'

test('an X post with a screenshot shows it at its own shape; very tall or wide ones are clamped', () => {
  const shot = (w, h) => tileOf({ id: 'x:1', type: 'x', media: { images: ['https://img/a.jpg'], shot: { url: 'https://img/s.webp', w, h } } })
  expect(shot(550, 700)).toEqual({ kind: 'shot', src: 'https://img/s.webp', ratio: 550 / 700 })
  expect(shot(550, 2400).ratio).toBe(RATIO_MIN)
  expect(shot(2400, 550).ratio).toBe(RATIO_MAX)
})

test('a webpage with a first-screen shot shows it as a picture; without one it stays a card', () => {
  const page = { id: 'web:1', type: 'webpage', media: { images: ['https://img/cover.jpg'], shot: { url: 'https://img/p.webp', w: 1280, h: 800 } } }
  expect(tileOf(page)).toEqual({ kind: 'picture', src: 'https://img/p.webp', ratio: 1.6 })
  expect(zoomOf(page)?.src).toBe('https://img/p.webp')
  expect(tileOf({ ...page, media: { images: ['https://img/cover.jpg'] } }).kind).toBe('card')
})

test('without a usable screenshot an X post is a card with its first picture', () => {
  expect(tileOf({ id: 'x:2', type: 'x', media: { images: ['https://img/a.jpg'] } })).toEqual({ kind: 'card', src: 'https://img/a.jpg', ratio: CARD_RATIO })
  expect(tileOf({ id: 'x:3', type: 'x', media: { shot: { url: 'https://img/s.webp', w: 0, h: 0 } } })).toEqual({ kind: 'card', src: null, ratio: CARD_RATIO })
  expect(tileOf({ id: 'x:4', type: 'x', media: null }).kind).toBe('card')
})

test('pictures, page screenshots and videos show their picture; other things are text cards', () => {
  expect(tileOf({ id: 'img:1', type: 'image', media: { images: ['https://img/p.png'] } })).toEqual({ kind: 'picture', src: 'https://img/p.png', ratio: 1 })
  expect(tileOf({ id: 'web:1', type: 'webpage', media: { images: ['https://img/w.png'], screenshot: true } }).kind).toBe('picture')
  expect(tileOf({ id: 'yt:dQw4w9WgXcQ', type: 'video', media: { images: ['/files/yt_a/thumbnail.jpg'] } })).toEqual({ kind: 'picture', src: '/files/yt_a/thumbnail.jpg', ratio: 16 / 9 })
  expect(tileOf({ id: 'vid:1', type: 'video', media: { images: ['/files/p.jpg'], width: 720, height: 1280 } }).ratio).toBeCloseTo(720 / 1280)
  expect(tileOf({ id: 'video:abc', type: 'video', media: {} }).kind).toBe('card')
  expect(tileOf({ id: 'web:2', type: 'webpage', media: { images: ['https://img/cover.jpg'] } })).toEqual({ kind: 'card', src: 'https://img/cover.jpg', ratio: CARD_RATIO })
  expect(tileOf({ id: 'text:1', type: 'text' })).toEqual({ kind: 'card', src: null, ratio: CARD_RATIO })
})

test('justified rows fill the width at one height per row; the last row keeps the target height', () => {
  const ratios = [0.8, 0.75, 1, 0.9, 1.2, 0.7, 0.8, 1.5, 0.6]
  const { boxes, height } = justify(ratios, 1000, { row: 240, gap: 10 })
  expect(boxes).toHaveLength(ratios.length)
  const rows = Object.values(Object.groupBy(boxes.map((b, i) => ({ ...b, i })), (b) => b.y))
  for (const r of rows.slice(0, -1)) {
    expect(new Set(r.map((b) => b.h)).size).toBe(1)
    const right = r.at(-1).x + r.at(-1).w
    expect(right).toBeCloseTo(1000, 6)
  }
  const last = rows.at(-1)
  expect(last.every((b) => b.h === 240)).toBe(true)
  expect(last.at(-1).x + last.at(-1).w).toBeLessThanOrEqual(1000)
  for (const [i, b] of boxes.entries()) expect(b.w / b.h).toBeCloseTo(ratios[i], 9)
  expect(height).toBeCloseTo(rows.at(-1)[0].y + 240, 9)
})

test('a row breaks where its height lands nearer the target', () => {
  // adding the fourth tile would shrink the row to 1000/4.2 ≈ 238 (near 250): it stays in the row
  expect(justify([1, 1, 1, 1.2, 1], 1000, { row: 250, gap: 0 }).boxes[3].y).toBe(0)
  // adding a very wide fourth tile would shrink the row to 1000/7 ≈ 143: the row stops at three (≈333) instead
  const { boxes, height } = justify([1, 1, 1, 4], 1000, { row: 250, gap: 0 })
  expect(boxes[2].h).toBeCloseTo(1000 / 3, 9)
  expect(boxes[3]).toEqual({ x: 0, y: 1000 / 3, w: 1000, h: 250 })
  expect(height).toBeCloseTo(1000 / 3 + 250, 9)
  // one tile wider than the grid shrinks to fit; nothing to place is an empty grid
  expect(justify([10], 1000, { row: 250, gap: 0 }).boxes[0]).toEqual({ x: 0, y: 0, w: 1000, h: 100 })
  expect(justify([], 1000)).toEqual({ boxes: [], height: 0 })
})

test('screenshots and pictures can be enlarged; text cards cannot', () => {
  expect(zoomOf({ id: 'x:1', type: 'x', media: { shot: { url: 'https://img/s.webp', w: 550, h: 700 } } })?.src).toBe('https://img/s.webp')
  expect(zoomOf({ id: 'img:1', type: 'image', media: { images: ['https://img/p.png'] } })?.kind).toBe('picture')
  expect(zoomOf({ id: 'x:2', type: 'x', media: { images: ['https://img/a.jpg'] } })).toBeNull()
  expect(zoomOf({ id: 'text:1', type: 'text' })).toBeNull()
  expect(zoomOf(undefined)).toBeNull()
})

test('the source address reads as host and path', () => {
  expect(sourceLabel('https://x.com/seanaiux/status/2115162868039442861')).toBe('x.com/seanaiux/status/2115162868039442861')
  expect(sourceLabel('https://www.example.com/a/b/?q=1')).toBe('example.com/a/b?q=1')
  expect(sourceLabel('not a url')).toBe('not a url')
  expect(sourceLabel(null)).toBe('')
})


// ---------- list rows: the grid tile's picture as a thumbnail at the row's side ----------
const read = (f) => Bun.file(new URL(`./${f}`, import.meta.url)).text()
const css = await read('app.css')
const appJs = await read('app.js')
// a top-level rule (not indented, so not one inside a media query)
const rule = (sel) => css.match(new RegExp(`^${sel.replace(/[.[\]()*+?^$|\\]/g, '\\$&')}\\{([^}]*)\\}`, 'm'))?.[1] || ''
const phone = css.match(/@media \(max-width:640px\)\{([\s\S]*?)\n\}/)?.[1] || ''

test('a row shows the same picture as its grid tile; screenshots show their top', () => {
  const xShot = { id: 'x:1', type: 'x', media: { images: ['https://img/a.jpg'], shot: { url: 'https://img/s.webp', w: 550, h: 700 } } }
  expect(thumbOf(xShot)).toEqual({ src: 'https://img/s.webp', crop: 'top' })
  const page = { id: 'web:1', type: 'webpage', media: { images: ['https://img/c.jpg'], shot: { url: 'https://img/p.webp', w: 1280, h: 800 } } }
  expect(thumbOf(page)).toEqual({ src: 'https://img/p.webp', crop: 'top' })
  expect(thumbOf({ id: 'yt:dQw4w9WgXcQ', type: 'video', media: { images: ['/files/t.jpg'] } })).toEqual({ src: '/files/t.jpg', crop: '' })
  expect(thumbOf({ id: 'img:1', type: 'image', media: { images: ['https://img/p.png'] } })).toEqual({ src: 'https://img/p.png', crop: '' })
  // a card's first picture (an X post without its screenshot, a page with pictures but no first screen yet)
  expect(thumbOf({ id: 'x:2', type: 'x', media: { images: ['https://img/a.jpg'] } })).toEqual({ src: 'https://img/a.jpg', crop: '' })
  expect(thumbOf({ id: 'web:2', type: 'webpage', media: { images: ['https://img/cover.jpg'] } })?.src).toBe('https://img/cover.jpg')
  for (const it of [xShot, page, { id: 'img:1', type: 'image', media: { images: ['https://img/p.png'] } }]) expect(thumbOf(it).src).toBe(tileOf(it).src)
})

test('rows with nothing to show get no thumbnail at all', () => {
  expect(thumbOf({ id: 'text:1', type: 'text' })).toBeNull()
  expect(thumbOf({ id: 'web:3', type: 'webpage', media: {} })).toBeNull()
  expect(thumbOf({ id: 'vid:1', type: 'video', media: { upload: true } })).toBeNull()
  expect(thumbOf({ id: 'x:3', type: 'x', media: null })).toBeNull()
  expect(thumbOf(null)).toBeNull()
  expect(thumbOf()).toBeNull()
  expect(rowPic({ id: 'text:1', type: 'text' })).toBe('')
})

test('the thumbnail markup: a fixed box, a lazy picture, nothing for screen readers', () => {
  const html = rowPic({ id: 'x:1', type: 'x', media: { shot: { url: 'https://img/s.webp', w: 550, h: 700 } } })
  expect(html).toMatch(/^<span class="fr-pic top" aria-hidden="true"><img [^>]*><\/span>$/)
  for (const a of ['src="https://img/s.webp"', 'alt=""', 'width="168"', 'height="112"', 'loading="lazy"', 'decoding="async"']) expect(html).toContain(a)
  expect(rowPic({ id: 'img:1', type: 'image', media: { images: ['https://img/p.png'] } })).toStartWith('<span class="fr-pic" ')
  expect(rowPic({ id: 'yt:dQw4w9WgXcQ', type: 'video' })).toBe('')
  // the address comes from saved data: it can never close the attribute
  const odd = rowPic({ id: 'img:2', type: 'image', media: { images: ['https://img/a"b<c>&\'.png'] } })
  expect(odd).toContain('src="https://img/a&quot;b&lt;c&gt;&amp;&#39;.png"')
})

test('the list row puts the thumbnail after the text and marks the row', () => {
  const row = appJs.match(/function itemRow\(it, i\) \{([\s\S]*?)\n\}/)?.[1] || ''
  expect(row).toContain('const pic = rowPic(it)')
  expect(row).toContain(`class="row-link\${pic ? ' has-pic' : ''}"`)
  expect(row.indexOf('${pic}')).toBeGreaterThan(row.lastIndexOf('</div>'))
  // the grid tiles are left as they were
  expect(appJs.match(/function tile\(it, i\) \{([\s\S]*?)\n\}/)?.[1]).not.toContain('rowPic')
})

test('the thumbnail has a fixed size, so rows never move while pictures load; the phone gets a smaller one beside the title', () => {
  const box = rule('.fr-pic')
  for (const d of ['flex:none', 'width:168px', 'height:112px', 'overflow:hidden']) expect(box).toContain(d)
  for (const d of ['position:absolute', 'inset:0', 'object-fit:cover']) expect(rule('.fr-pic img')).toContain(d)
  expect(rule('.fr-pic.top img')).toContain('object-position:top')
  // phone: the meta line, quote and tags keep the full width; only the title shares its line with the picture
  expect(phone).toContain('grid-template-areas:"av line line" "av title pic" ". quote quote" ". tags tags"')
  expect(phone).toMatch(/\.row-link\.has-pic\{display:grid;grid-template-columns:30px minmax\(0,1fr\) 78px;gap:0 12px;/)
  expect(phone).toContain('.has-pic .fr-main{display:contents}')
  expect(phone).toMatch(/\.has-pic \.fr-pic\{grid-area:pic;width:78px;height:52px;/)
})
