// Videos on the page: which picked files are videos, uploading a video in pieces, and the times that jump
// the player. No DOM here (video.test.js checks it); app.js draws the tray and the reader.

export const MAX_VIDEO = 2048 * 1024 * 1024        // one upload (the server says the same, VIDEO_UPLOAD_MAX_MB)
export const PIECE = 16 * 1024 * 1024              // one PUT; a proxy in front of the app may refuse a larger body
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|3gp|mkv)$/i

/** A picked, dropped or pasted file that is a video (iPhone: video/quicktime, .mov). */
export const looksLikeVideo = (file) => /^video\//.test(file?.type || '') || VIDEO_EXT.test(file?.name || '')

/** `{action: 'keep'}` or `{action: 'reject', reason}` (i18n key under pic.). */
export function planVideo({ size }) {
  if (!(size > 0)) return { action: 'reject', reason: 'empty' }
  if (size > MAX_VIDEO) return { action: 'reject', reason: 'videoTooBig' }
  return { action: 'keep' }
}

/** 72 → "01:12" (minutes not wrapped). */
export const stamp = (sec) => {
  const s = Math.max(0, Math.floor(Number(sec) || 0))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

/** "#t=72s" / "#t=72" → seconds, else null. */
export function seekOf(href) {
  const m = /#t=(\d+(?:\.\d+)?)s?$/.exec(String(href || ''))
  return m ? Number(m[1]) : null
}

/** PUT one piece with upload progress. Resolves with the size of the file after it; rejects with status / size. */
export function putPiece(XHR, url, blob, onProgress = () => {}) {
  return new Promise((resolve, reject) => {
    const x = new XHR()
    x.open('PUT', url)
    x.upload.onprogress = (e) => { if (e.lengthComputable && e.total) onProgress(e.loaded / e.total) }
    x.onload = () => {
      let body
      try { body = JSON.parse(x.responseText) } catch { body = { ok: false, error: `HTTP ${x.status}` } }
      const size = body?.data?.size ?? body?.size
      if (x.status >= 200 && x.status < 300 && body.ok !== false) resolve(Number(size))
      else reject(Object.assign(new Error(body.error || `HTTP ${x.status}`), { status: x.status, size: Number.isFinite(Number(size)) ? Number(size) : null }))
    }
    x.onerror = () => reject(Object.assign(new Error('network'), { network: true }))
    x.send(blob)
  })
}

/**
 * Send `file` to `url` in pieces (`?offset=` says where each one starts). A 409 carries the size the server
 * already has, and the upload continues from there; a dropped connection sends the same piece again.
 */
export async function uploadVideo({ XHR, file, url, onProgress = () => {}, piece = PIECE,
  wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let offset = 0, resyncs = 0, retries = 0
  const at = (o) => `${url}${url.includes('?') ? '&' : '?'}offset=${o}`
  while (offset < file.size) {
    const start = offset, end = Math.min(file.size, offset + piece)
    try {
      const size = await putPiece(XHR, at(start), file.slice(start, end), (f) => onProgress((start + f * (end - start)) / file.size))
      offset = Number.isFinite(size) && size > start ? size : end
      retries = 0
    } catch (e) {
      if (e.status === 409 && e.size != null && resyncs++ < 5) { offset = e.size; continue }
      if ((e.network || e.status === 502 || e.status === 503) && retries++ < 3) { await wait(1500 * retries); continue }
      throw e
    }
  }
  onProgress(1)
}
