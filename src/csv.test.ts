import { describe, expect, it } from 'vitest'
import { guessMapping, parseCsv } from './csv'

describe('parseCsv & guessMapping', () => {
  it('parses headers and rows, skipping blank lines', () => {
    const csv = 'word,meaning,pinyin,level\n\n服务员,waiter,fú wù yuán,HSK 2\n'
    const parsed = parseCsv(csv)
    expect(parsed.headers).toEqual(['word', 'meaning', 'pinyin', 'level'])
    expect(parsed.rows).toEqual([['服务员', 'waiter', 'fú wù yuán', 'HSK 2']])
  })

  it('guesses word, meaning, romanization, example, and notes columns', () => {
    expect(
      guessMapping(['word', 'meaning', 'pinyin', 'example', 'example translation', 'notes', 'level']),
    ).toEqual(['word', 'meaning', 'roman', 'example', 'exampleTranslation', 'notes', 'skip'])
  })
})
