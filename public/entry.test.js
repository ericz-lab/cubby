import { expect, test } from 'bun:test'

// The entry box's "+" adds pictures and videos. On iPhone Safari a button that opened a hidden file input from
// script did nothing when tapped, so the file input itself must be the thing the finger lands
// on: inside the "+", laid over it, transparent, never hidden and never opened by script.
const read = (f) => Bun.file(new URL(`./${f}`, import.meta.url)).text()
const html = await read('index.html')
const css = await read('app.css')
const js = await read('app.js')

const field = html.match(/<div class="ctl" id="capField">([\s\S]*?)\n\s*<\/div>/)?.[1] || ''
const plus = field.match(/<span class="cap-add" id="capAdd">([\s\S]*?)<\/span>/)?.[1] || ''
const fileInput = plus.match(/<input [^>]*type="file"[^>]*>/)?.[0] || ''
// a top-level rule (not indented, so not one inside a media query)
const rule = (sel) => css.match(new RegExp(`^${sel.replace(/[.[\]()*+?^$|\\]/g, '\\$&')}\\{([^}]*)\\}`, 'm'))?.[1] || ''

test('the "+" mark is back and the file input lies inside it', () => {
  expect(plus).toContain('<path d="M12 5v14M5 12h14"/>')
  expect(plus).not.toMatch(/<button/)
  expect(fileInput).toContain('id="capFile"')
  expect(fileInput).toContain('accept="image/*,video/*"')
  expect(fileInput).toContain('multiple')
  expect(fileInput).toContain('data-i18n-label="addPictures"')
  // the picker opens because the tap reaches this input, so nothing may hide it or take it out of reach
  expect(fileInput).not.toMatch(/\bhidden\b|class="vh"|aria-hidden|tabindex="-1"|disabled/)
  // the text box still follows the "+"
  expect(field.indexOf('id="capAdd"')).toBeLessThan(field.indexOf('id="capInput"'))
})

test('the file input covers the "+" and is transparent, not hidden', () => {
  expect(rule('.cap-add')).toContain('position:relative')
  const input = rule('.cap-add input[type=file]')
  for (const d of ['position:absolute', 'inset:0', 'width:100%', 'height:100%', 'opacity:0']) expect(input).toContain(d)
  expect(input).not.toMatch(/display:none|visibility:hidden|pointer-events:none/)
  // a phone gets a full-height target of at least 42px
  expect(css).toMatch(/@media \(max-width:640px\)\{[\s\S]*?\.cap-add\{width:42px;height:44px;/)
})

test('no script opens the picker', () => {
  expect(js).not.toMatch(/capFile['"]?\)\.click\(\)|showPicker\(/)
  expect(js).toContain("$('#capFile').addEventListener('change'")
  // while uploading, the input itself is disabled (that greys the "+")
  expect(js).toContain("$('#capFile').disabled = on")
  expect(rule('.cap-add:has(input:disabled)')).toContain('opacity')
})
