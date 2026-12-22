import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import type { Card } from './db'
import { cardFor, cardMeaning, cardsByWord, markOf } from './scan/cards'
import { Dictionary } from './scan/dictionary'
import { distanceTo, isSingle, joinColumns, layOut } from './scan/layout'

const dictionary = new Dictionary(
  gunzipSync(readFileSync(new URL('../public/scan/dictionary.bin', import.meta.url))).toString(),
)
const split = (text: string) => dictionary.split(text).map(([a, b]) => text.slice(a, b))
const box = (x: number, y: number, s = 100) => [
  { x, y },
  { x: x + s, y },
  { x: x + s, y: y + s },
  { x, y: y + s },
]
const across = (text: string) => ({
  text,
  glyphs: [...text].map((c, i) => ({ text: c, quad: box(i * 100, 0) })),
})
const words = (text: string) => layOut(across(text), dictionary)?.words.map((w) => w.text)

describe('scanner dictionary', () => {
  it('gives the usual reading first, in either script', () => {
    const pinyin = (text: string) => dictionary.lookUp({ text })[0]?.pinyin
    expect(pinyin('行')).toBe('xíng')
    expect(pinyin('银行')).toBe('yín háng')
    expect(pinyin('銀行')).toBe('yín háng')
    expect(pinyin('zzz')).toBeUndefined()
  })
  it('splits everyday signs into words', () => {
    expect(split('地铁站出口')).toEqual(['地铁站', '出口'])
    expect(split('宫保鸡丁盖饭')).toEqual(['宫保鸡丁', '盖饭'])
    expect(split('')).toEqual([])
  })
  it('says parts as they are said in the word they came from', () => {
    const parts = dictionary.partsOf({ text: '银行' })
    expect(parts.map((p) => dictionary.lookUp(p)[0].pinyin)).toEqual(['yín', 'háng'])
  })
})

describe('scanner layout', () => {
  it('ends a word at prices and letters, not at spaces', () => {
    expect(words('绿茶12/米饭')).toEqual(['绿茶', '米饭'])
    expect(words('出 口')).toEqual(['出口'])
    expect(words('EXIT 3')).toBeUndefined()
  })
  it('reads a stacked column downwards', () => {
    const singles = [...'行国中银'].map((c) => ({
      text: c,
      glyphs: [{ text: c, quad: box(500, '中国银行'.indexOf(c) * 120) }],
    }))
    expect(singles.every(isSingle)).toBe(true)
    const columns = joinColumns(singles)
    expect(columns).toHaveLength(1)
    const [word] = layOut(columns[0], dictionary)!.words
    expect(word.text).toBe('中国银行')
    expect(word.quad[2]).toEqual({ x: 600, y: 460 })
  })
  it('measures taps from the outline', () => {
    expect(distanceTo(box(0, 0), { x: 50, y: 50 })).toBe(0)
    expect(distanceTo(box(0, 0), { x: 120, y: 50 })).toBe(20)
  })
})

describe('scanned words and cards', () => {
  const card = (word: string, more: Partial<Card> = {}) => ({ word, ...more }) as Card

  it('keeps the first few plain senses', () => {
    expect(cardMeaning('exit; (loan) way out; CL:個|个[gè]; to speak; to export; port')).toBe(
      'exit; way out; to speak',
    )
    expect(cardMeaning('(particle)')).toBe('(particle)')
  })
  it('finds a card from a sign in traditional characters', () => {
    const cards = cardsByWord([card('银行')])
    const [word] = layOut(across('銀行'), dictionary)!.words
    expect(word.simplified).toBe('银行')
    expect(cardFor(cards, word)?.word).toBe('银行')
  })
  it('marks new, studied and settled words apart', () => {
    expect(markOf(undefined)).toBe('new')
    expect(markOf(card('银行'))).toBe('study')
    expect(markOf(card('银行', { known: true }))).toBe('quiet')
    expect(markOf(card('银行', { ignored: true }))).toBe('quiet')
  })
})
