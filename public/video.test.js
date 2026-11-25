import { expect, test } from 'bun:test'
import { MAX_VIDEO, looksLikeVideo, planVideo, stamp, seekOf, uploadVideo } from './video.js'

test('which picked files are videos (an iPhone .mov included), and which are too big', () => {
  expect(looksLikeVideo({ type: 'video/quicktime', name: 'IMG_0001.MOV' })).toBe(true)
  expect(looksLikeVideo({ type: '', name: 'clip.mp4' })).toBe(true)
  expect(looksLikeVideo({ type: 'image/heic', name: 'IMG_0002.HEIC' })).toBe(false)
  expect(planVideo({ size: 10 })).toEqual({ action: 'keep' })
  expect(planVideo({ size: 0 })).toEqual({ action: 'reject', reason: 'empty' })
  expect(planVideo({ size: MAX_VIDEO + 1 })).toEqual({ action: 'reject', reason: 'videoTooBig' })
  expect([stamp(0), stamp(72.5), stamp(3725)]).toEqual(['00:00', '01:12', '62:05'])
  expect([seekOf('#t=72'), seekOf('#t=72.5s'), seekOf('https://youtu.be/a#t=9'), seekOf('#x')]).toEqual([72, 72.5, 9, null])
})

// A fake XMLHttpRequest over a fake server: `store` is the upload so far (offset 0 starts it over, as on the
// real server); `loseAnswer(n)` keeps the n-th piece but loses its answer (the network dropped on the way back).
function fakeXHR(store, { loseAnswer = () => false, sizeCap = Infinity } = {}) {
  const calls = []
  class X {
    upload = {}
    open(method, url) { this.url = url }
    send(blob) {
      const u = new URL(this.url, 'https://app.test')
      const offset = Number(u.searchParams.get('offset'))
      calls.push(`server@${offset}+${blob.size}`)
      const n = calls.length
      queueMicrotask(async () => {
        const text = await blob.text()
        if (offset === 0) store.data = ''
        if (offset !== store.data.length) { this.status = 409; this.responseText = JSON.stringify({ ok: false, error: 'bad_offset', size: store.data.length }) }
        else if (offset + text.length > sizeCap) { this.status = 400; this.responseText = '{"ok":false,"error":"too big"}' }
        else {
          store.data += text
          if (loseAnswer(n)) return this.onerror()
          this.upload.onprogress?.({ lengthComputable: true, loaded: blob.size, total: blob.size })
          this.status = 200
          this.responseText = JSON.stringify({ ok: true, data: { size: store.data.length } })
        }
        this.onload()
      })
    }
  }
  return { X, calls }
}
const file = new Blob(['abcdefghij'])

test('a lost answer: the piece is sent again, a 409 says it had arrived, the upload carries on from there; other errors stop it', async () => {
  const store = { data: '' }
  const { X, calls } = fakeXHR(store, { loseAnswer: (n) => n === 2 })
  const waits = []
  await uploadVideo({ XHR: X, file, url: '/api/videos/5/upload', piece: 4, wait: async (ms) => { waits.push(ms) } })
  expect(store.data).toBe('abcdefghij')
  expect(calls).toEqual(['server@0+4', 'server@4+4', 'server@4+4', 'server@8+2'])
  expect(waits).toEqual([1500])
  const bad = fakeXHR({ data: '' }, { sizeCap: 5 })
  await expect(uploadVideo({ XHR: bad.X, file, url: '/api/videos/5/upload', piece: 4 })).rejects.toThrow('too big')
  const gone = fakeXHR({ data: '' }, { loseAnswer: () => true })
  await expect(uploadVideo({ XHR: gone.X, file, url: '/api/videos/5/upload', piece: 4, wait: async () => {} })).rejects.toThrow('network')
})
