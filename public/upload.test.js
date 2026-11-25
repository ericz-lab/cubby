import { expect, test } from 'bun:test'
import { MAX_FILES, MAX_INPUT, MAX_STORED, sniffType, looksLikeImage, plan, fit, prepareImage, withType, fmtBytes, sendPicture } from './upload.js'

const bytes = (...xs) => new Uint8Array(xs.flat())
const ascii = (s) => [...s].map((c) => c.charCodeAt(0))
const PNG = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0])
const HEIC = bytes([0, 0, 0, 0x18], ascii('ftypheic'), [0, 0, 0, 0])
// a File of `size` bytes that starts with `head`
const fileOf = (head, size, name, type) => {
  const b = new Uint8Array(size); b.set(head.slice(0, size))
  return new File([b], name, { type })
}

test('pictures are recognised by their bytes, not their name or declared type', () => {
  expect(sniffType(PNG)).toBe('image/png')
  expect(sniffType(JPEG)).toBe('image/jpeg')
  expect(sniffType(bytes(ascii('GIF89a')))).toBe('image/gif')
  expect(sniffType(bytes(ascii('RIFF'), [1, 2, 3, 4], ascii('WEBP')))).toBe('image/webp')
  expect(sniffType(HEIC)).toBe('image/heic')
  expect(sniffType(bytes([0, 0, 0, 0x18], ascii('ftypmif1'), [0, 0, 0, 0]))).toBe('image/heic')
  expect(sniffType(bytes([0, 0, 0, 0x18], ascii('ftypavif'), [0, 0, 0, 0]))).toBe('image/avif')
  expect(sniffType(bytes(ascii('%PDF-1.7')))).toBeNull()
  expect(sniffType(bytes([1]))).toBeNull()
})

test('a picked, pasted or dropped file gets a thumbnail when it may be a picture', () => {
  expect(looksLikeImage({ name: 'a.jpg', type: 'image/jpeg' })).toBe(true)
  expect(looksLikeImage({ name: 'IMG_0001.HEIC', type: '' })).toBe(true)     // Chrome on Windows gives HEIC no type
  expect(looksLikeImage({ name: 'IMG_0001.heic', type: 'image/heic' })).toBe(true)
  expect(looksLikeImage({ name: 'doc.pdf', type: 'application/pdf' })).toBe(false)
  expect(looksLikeImage({ name: 'notes.txt', type: 'text/plain' })).toBe(false)
})

test('plan: small common pictures go as they are; others are shrunk or refused', () => {
  expect(plan({ size: 1000, type: 'image/jpeg' })).toEqual({ action: 'keep' })
  expect(plan({ size: MAX_STORED, type: 'image/png' })).toEqual({ action: 'keep' })
  expect(plan({ size: MAX_STORED + 1, type: 'image/jpeg' })).toEqual({ action: 'shrink', reason: 'size' })
  expect(plan({ size: 1000, type: 'image/heic' })).toEqual({ action: 'shrink', reason: 'format' })
  expect(plan({ size: 1000, type: 'image/avif' })).toEqual({ action: 'shrink', reason: 'format' })
  expect(plan({ size: 1000, type: '' })).toEqual({ action: 'shrink', reason: 'format' })
  expect(plan({ size: MAX_STORED + 1, type: 'image/gif' })).toEqual({ action: 'reject', reason: 'gifTooBig' })
  expect(plan({ size: MAX_INPUT + 1, type: 'image/jpeg' })).toEqual({ action: 'reject', reason: 'tooBig' })
  expect(plan({ size: 1000, type: 'application/pdf' })).toEqual({ action: 'reject', reason: 'notImage' })
  expect(MAX_STORED).toBe(5 * 1024 * 1024)   // the space's model service refuses larger images
  expect(MAX_FILES).toBe(20)
})

test('fit scales the longer side down to the edge and never up', () => {
  expect(fit(8064, 6048, 4096)).toEqual({ w: 4096, h: 3072 })
  expect(fit(1179, 2556, 4096)).toEqual({ w: 1179, h: 2556 })
  expect(fit(3000, 12000, 4096)).toEqual({ w: 1024, h: 4096 })
})

test('prepareImage sends a small JPEG as it is, under its sniffed type', async () => {
  const codec = { decode: () => { throw new Error('should not decode') }, encode: () => null }
  const f = fileOf(JPEG, 2000, 'photo.png', 'image/png')
  const r = await prepareImage(f, codec)
  expect(r).toMatchObject({ type: 'image/jpeg', shrunk: false })
  expect(r.blob).toBe(f)
})

test('prepareImage redraws HEIC and large photos as a JPEG within the limit', async () => {
  const sizes = []
  const codec = {
    decode: async () => ({ width: 8064, height: 6048, close() { this.closed = true } }),
    // the first try is still too big, the second fits
    encode: async (img, w, h, q) => { sizes.push([w, h, q]); return new Blob([new Uint8Array(sizes.length === 1 ? MAX_STORED + 1 : 1234)], { type: 'image/jpeg' }) },
  }
  const r = await prepareImage(fileOf(HEIC, 3000, 'IMG_0001.HEIC', ''), codec)
  expect(r).toMatchObject({ type: 'image/jpeg', shrunk: true, from: 'image/heic', w: 4096, h: 3072 })
  expect(r.blob.size).toBe(1234)
  expect(sizes).toEqual([[4096, 3072, 0.86], [4096, 3072, 0.75]])

  const big = await prepareImage(fileOf(JPEG, MAX_STORED + 10, 'big.jpg', 'image/jpeg'), { ...codec, encode: async () => new Blob([new Uint8Array(10)]) })
  expect(big).toMatchObject({ type: 'image/jpeg', shrunk: true })
})

test('prepareImage says why a file cannot be kept', async () => {
  const unreadable = { decode: async () => { throw new Error('EncodingError') }, encode: async () => null }
  expect(await prepareImage(fileOf(HEIC, 100, 'a.heic', 'image/heic'), unreadable)).toMatchObject({ error: 'unreadable' })
  const tooBig = { decode: async () => ({ width: 100, height: 100 }), encode: async () => new Blob([new Uint8Array(MAX_STORED + 1)]) }
  expect(await prepareImage(fileOf(JPEG, MAX_STORED + 1, 'a.jpg', 'image/jpeg'), tooBig)).toMatchObject({ error: 'cannotShrink' })
  const gif = fileOf(bytes(ascii('GIF89a')), MAX_STORED + 1, 'a.gif', 'image/gif')
  expect(await prepareImage(gif, unreadable)).toMatchObject({ error: 'gifTooBig' })
  expect(await prepareImage(fileOf(bytes(ascii('%PDF')), 10, 'a.pdf', 'application/pdf'), unreadable)).toMatchObject({ error: 'notImage' })
})

test('withType names the sniffed type in the data URL', () => {
  expect(withType('data:application/octet-stream;base64,AAAA', 'image/jpeg')).toBe('data:image/jpeg;base64,AAAA')
  expect(withType('data:;base64,AAAA', 'image/png')).toBe('data:image/png;base64,AAAA')
  expect(withType('data:image/png;base64,AAAA', 'image/png')).toBe('data:image/png;base64,AAAA')
})

test('fmtBytes', () => {
  expect(fmtBytes(500)).toBe('1 KB')
  expect(fmtBytes(640 * 1024)).toBe('640 KB')
  expect(fmtBytes(2.25 * 1048576)).toBe('2.3 MB')
  expect(fmtBytes(12 * 1048576)).toBe('12 MB')
})

// a stand-in XMLHttpRequest that answers with `status` and `body` (or fails the connection)
function fakeXHR({ status = 200, body = '{"ok":true}', network = false } = {}) {
  const sent = []
  class X {
    upload = {}
    open(method, url) { this.method = method; this.url = url }
    setRequestHeader(k, v) { this.header = [k, v] }
    send(data) {
      sent.push({ method: this.method, url: this.url, header: this.header, data: JSON.parse(data) })
      queueMicrotask(() => {
        if (network) return this.onerror()
        this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 })
        this.status = status; this.responseText = body; this.onload()
      })
    }
  }
  return { X, sent }
}

test('sendPicture posts the data URL and note, reports progress, and passes on errors', async () => {
  const { X, sent } = fakeXHR({ body: '{"ok":true,"existed":true}' })
  const seen = []
  const r = await sendPicture(X, { dataUrl: 'data:image/png;base64,AAAA', note: 'from the phone' }, (f) => seen.push(f))
  expect(r.existed).toBe(true)
  expect(seen).toEqual([0.5, 1])
  expect(sent[0]).toEqual({ method: 'POST', url: '/api/upload', header: ['content-type', 'application/json'],
    data: { dataUrl: 'data:image/png;base64,AAAA', note: 'from the phone' } })

  const bad = fakeXHR({ status: 400, body: '{"ok":false,"error":"不是合法的图片 dataURL"}' })
  await expect(sendPicture(bad.X, { dataUrl: 'x' })).rejects.toThrow('不是合法的图片 dataURL')
  expect(bad.sent[0].data.note).toBeNull()
  const gone = fakeXHR({ network: true })
  await expect(sendPicture(gone.X, { dataUrl: 'x' })).rejects.toMatchObject({ network: true })
  const html = fakeXHR({ status: 502, body: '<html>bad gateway</html>' })
  await expect(sendPicture(html.X, { dataUrl: 'x' })).rejects.toThrow('HTTP 502')
})
