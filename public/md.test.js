import { expect, test } from 'bun:test'
import md from './md.js'
const renderMd = md.renderMd || md

test('a table made only of separator rows renders nothing instead of failing', () => {
  expect(() => renderMd('|  |\n| --- |\ntext')).not.toThrow()
  expect(renderMd('| --- |\ntext')).toBe('<p>text</p>')
})

test('a table, a list and a heading', () => {
  const html = renderMd('# T\n\n- a\n- b\n\n| k | v |\n| --- | --- |\n| 1 | 2 |')
  expect(html).toContain('<h3>T</h3>')
  expect(html).toContain('<ul><li>a</li><li>b</li></ul>')
  expect(html).toContain('<th>k</th>')
  expect(html).toContain('<td>2</td>')
})
