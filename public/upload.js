// Pictures added on the entry box before they are kept: which files count as pictures, what each one
// becomes before it is sent, and how it is sent. No DOM here (upload.test.js checks it); app.js draws
// the tray and hands in the browser's decoder and encoder.
//
// Each picture is kept as its own image item through POST /api/upload, like the CLI and the old
// paste/drop path. What is sent must stay within what the rest of the pipeline takes: the space's
// model service reads png, jpeg, gif and webp up to 5 MB, so anything else (HEIC from a Mac, AVIF,
// BMP, TIFF) or anything larger is redrawn in the browser as a JPEG, longest side at most 4096 px.

export const MAX_FILES = 20                     // pictures in one save
export const MAX_INPUT = 40 * 1024 * 1024       // an original larger than this is not read at all (phone memory)
export const MAX_STORED = 5 * 1024 * 1024       // what is sent for one picture (the model service's limit)
export const KEEP_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']
// Tries in order until the JPEG fits MAX_STORED. 4096 px is also the largest canvas iOS Safari draws
// safely for a 4:3 photo (16.7 megapixels).
export const SHRINK_STEPS = [
  { edge: 4096, quality: 0.86 }, { edge: 4096, quality: 0.75 },
  { edge: 3072, quality: 0.8 }, { edge: 2304, quality: 0.8 }, { edge: 1600, quality: 0.78 },
]

const IMAGE_EXT = /\.(jpe?g|png|gif|webp|heic|heif|avif|bmp|tiff?)$/i

/** The real type from the first bytes; a file's declared type and name are not trusted for what is sent. */
export function sniffType(b) {
  if (!b || b.length < 4) return null
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif'
  const ascii = (from, to) => String.fromCharCode(...b.slice(from, to))
  if (b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  if (b.length >= 12 && ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12)
    if (/^avi[fs]$/.test(brand)) return 'image/avif'
    if (/^(heic|heix|heim|heis|hevc|hevx|mif1|msf1)$/.test(brand)) return 'image/heic'
  }
  if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp'
  return null
}

/** Whether a dropped, pasted or picked file is worth a thumbnail (an empty type is decided by its bytes later). */
export const looksLikeImage = (file) => /^image\//.test(file?.type || '') || IMAGE_EXT.test(file?.name || '') || !file?.type

/**
 * What to do with one file: `keep` sends it as it is, `shrink` redraws it as a JPEG, `reject` says why not.
 * `type` is the sniffed type, or the declared one when the bytes are not recognised.
 */
export function plan({ size, type }) {
  if (size > MAX_INPUT) return { action: 'reject', reason: 'tooBig' }
  if (KEEP_TYPES.includes(type) && size <= MAX_STORED) return { action: 'keep' }
  // a GIF over the limit would lose its animation when redrawn
  if (type === 'image/gif') return { action: 'reject', reason: 'gifTooBig' }
  if (type && !/^image\//.test(type)) return { action: 'reject', reason: 'notImage' }
  return { action: 'shrink', reason: KEEP_TYPES.includes(type) ? 'size' : 'format' }
}

/** Scale (w, h) down so the longer side is at most `edge`; never up. */
export function fit(w, h, edge) {
  const k = Math.min(1, edge / Math.max(w, h))
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) }
}

/**
 * Turn one file into what is sent: `{ blob, type, shrunk }`, or `{ error }` with an i18n reason key
 * (`tooBig`, `gifTooBig`, `notImage`, `unreadable`, `cannotShrink`).
 * `codec.decode(file)` → `{ width, height, close? }` (throws when the browser cannot read the format);
 * `codec.encode(img, w, h, quality)` → a JPEG Blob.
 */
export async function prepareImage(file, codec) {
  const head = new Uint8Array(await file.slice(0, 32).arrayBuffer())
  const type = sniffType(head) || file.type || ''
  const p = plan({ size: file.size, type })
  if (p.action === 'reject') return { error: p.reason, type }
  if (p.action === 'keep') return { blob: file, type, shrunk: false }
  let img
  try { img = await codec.decode(file) } catch { return { error: 'unreadable', type } }
  try {
    for (const s of SHRINK_STEPS) {
      const { w, h } = fit(img.width, img.height, s.edge)
      const blob = await codec.encode(img, w, h, s.quality)
      if (blob && blob.size <= MAX_STORED) return { blob, type: 'image/jpeg', shrunk: true, from: type, w, h }
    }
  } catch { return { error: 'unreadable', type } }
  finally { img.close?.() }
  return { error: 'cannotShrink', type }
}

/** A data URL that names the sniffed type, whatever the browser's reader put there. */
export const withType = (dataUrl, type) => String(dataUrl).replace(/^data:[^,]*?;base64,/, `data:${type};base64,`)

/** 1.2 MB / 640 KB, for sizes shown next to the pictures. */
export function fmtBytes(n) {
  if (n >= 1024 * 1024) return `${(n / 1048576).toFixed(n >= 10 * 1048576 ? 0 : 1)} MB`
  return `${Math.max(1, Math.round(n / 1024))} KB`
}

/**
 * POST one picture with upload progress (fetch has none). `XHR` is the browser's XMLHttpRequest.
 * Resolves with the server's body; rejects with its error, or `network` when nothing came back.
 */
export function sendPicture(XHR, { dataUrl, note }, onProgress = () => {}) {
  return new Promise((resolve, reject) => {
    const x = new XHR()
    x.open('POST', '/api/upload')
    x.setRequestHeader('content-type', 'application/json')
    x.upload.onprogress = (e) => { if (e.lengthComputable && e.total) onProgress(e.loaded / e.total) }
    x.onload = () => {
      let body
      try { body = JSON.parse(x.responseText) } catch { body = { ok: false, error: `HTTP ${x.status}` } }
      if (x.status >= 200 && x.status < 300 && body.ok !== false) { onProgress(1); resolve(body) }
      else reject(new Error(body.error || `HTTP ${x.status}`))
    }
    x.onerror = () => reject(Object.assign(new Error('network'), { network: true }))
    x.send(JSON.stringify({ dataUrl, note: note || null }))
  })
}
