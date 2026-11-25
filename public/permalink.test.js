import { expect, test } from 'bun:test'
import { itemRoute } from './item-route.js'

function page(href, load = async (id) => ({ id, type: 'text', status: 'done' })) {
  const location = { href }
  const entries = [], shown = [], events = {}
  let hidden = 0
  const route = itemRoute({
    location,
    history: { pushState: (_, __, url) => { entries.push(url.href); location.href = url.href } },
    window: { addEventListener: (name, fn) => { events[name] = fn } },
    load, show: (item) => shown.push(item), hide: () => { hidden++ },
  })
  return { route, location, entries, shown, events, hidden: () => hidden }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

test('opening and closing preserve unrelated URL state and encode item IDs', async () => {
  const p = page('https://app.test/?cat=design#section')
  await p.route.open('x:123')
  expect(p.location.href).toBe('https://app.test/?cat=design&item=x%3A123#section')
  expect(p.shown).toEqual([{ id: 'x:123', type: 'text', status: 'done' }])
  expect(p.route.current()).toBe('x:123')
  p.route.close()
  expect(p.location.href).toBe('https://app.test/?cat=design#section')
  expect(p.hidden()).toBe(2)
})

test('direct loads and browser navigation restore details without adding history', async () => {
  const p = page('https://app.test/?item=text%3Aabc')
  p.route.restore(); await settle()
  expect(p.shown.map((i) => i.id)).toEqual(['text:abc'])
  expect(p.entries).toHaveLength(0)
  p.location.href = 'https://app.test/'
  const before = p.hidden()
  p.events.popstate()
  expect(p.hidden()).toBe(before + 1)
  p.location.href = 'https://app.test/?item=text%3Aabc'
  p.events.popstate(); await settle()
  expect(p.shown).toHaveLength(2)
  expect(p.entries).toHaveLength(0)
})

test('closing during a pending fetch prevents a stale detail from opening', async () => {
  let release
  const pending = new Promise((resolve) => { release = resolve })
  const p = page('https://app.test/', async (id) => { await pending; return { id } })
  const opened = p.route.open('text:abc')
  p.route.close(); release(); await opened
  expect(p.shown).toHaveLength(0)
})

test('a slower earlier item never replaces a later one', async () => {
  let release
  const slow = new Promise((resolve) => { release = resolve })
  const p = page('https://app.test/', async (id) => { if (id === 'a') await slow; return { id } })
  const first = p.route.open('a')
  await p.route.open('b')
  release(); await first
  expect(p.shown.map((i) => i.id)).toEqual(['b'])
})

test('missing items and network failures are shown as errors and can be dismissed', async () => {
  for (const load of [async () => { throw new Error('Not found') }, async () => { throw new Error('Offline') }]) {
    const p = page('https://app.test/?item=text%3Amissing', load)
    await p.route.open('text:missing', false)
    expect(p.shown[0].loadError.message).toMatch(/Not found|Offline/)
    p.route.close()
    expect(p.location.href).toBe('https://app.test/')
  }
})

test('an item that carries its own error field is shown as the item, not as a load failure', async () => {
  const kept = { id: 'web:abc', type: 'webpage', status: 'done', error: 'ai: model timeout' }
  const p = page('https://app.test/', async () => kept)
  await p.route.open('web:abc')
  expect(p.shown).toEqual([kept])
  expect(p.shown[0].loadError).toBeUndefined()
})
