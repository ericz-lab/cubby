import { expect, test } from 'bun:test'
import { MESSAGES, translate, detectLang } from './i18n.js'

test('both languages carry the same keys and placeholders', () => {
  expect(Object.keys(MESSAGES.en).sort()).toEqual(Object.keys(MESSAGES.zh).sort())
  const vars = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
  for (const k of Object.keys(MESSAGES.zh)) expect(vars(MESSAGES.en[k])).toEqual(vars(MESSAGES.zh[k]))
})

test('translate fills placeholders; language follows the hint, the stored choice, then the browser', () => {
  expect(translate('en', 'count', { n: 3 })).toBe('3 items')
  expect(translate('zh', 'cls.done', { sorted: 2, total: 5 })).toBe('已分类 2 / 5')
  expect(translate('en', 'no.such.key')).toBe('no.such.key')
  expect(detectLang('en', 'zh-CN')).toBe('en')
  expect(detectLang(null, 'zh-CN')).toBe('zh')
  expect(detectLang(null, 'en-US')).toBe('en')
  expect(detectLang('zh', ['en-US'], 'en')).toBe('en')
  expect(detectLang(null, ['en-US'], 'zh-CN')).toBe('zh')
  expect(detectLang(null, ['fr-FR', 'zh-CN'])).toBe('zh')
  expect(detectLang(null, ['fr-FR'])).toBe('en')
})
