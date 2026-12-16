import { describe, expect, it } from 'vitest'
import {
  isSceneHeader,
  looksLikeScript,
  parseSpeakerPrefix,
  speakerColorIndex,
  spokenTextForSentence,
} from './script'

describe('isSceneHeader', () => {
  it('detects bracketed scene headers and rejects normal lines', () => {
    expect(isSceneHeader('[Warung kopi dekat kos — sore]')).toBe(true)
    expect(isSceneHeader('  [Pasar pagi]  ')).toBe(true)
    expect(isSceneHeader('Tari: [halo]')).toBe(false)
    expect(isSceneHeader('[Line 1]\n[Line 2]')).toBe(false)
    expect(isSceneHeader('[]')).toBe(false)
  })
})

describe('parseSpeakerPrefix', () => {
  it('parses Indonesian and Chinese speaker prefixes cleanly', () => {
    expect(parseSpeakerPrefix('Tari: Mas, es kopi susu satu ya.')).toEqual({
      speaker: 'Tari',
      prefixLen: 5,
    })
    expect(parseSpeakerPrefix('Mas Ojol: Sebentar ya Mbak, lagi macet.')).toEqual({
      speaker: 'Mas Ojol',
      prefixLen: 9,
    })
    expect(parseSpeakerPrefix('前台：不好意思啊，今天人特别多。')).toEqual({
      speaker: '前台',
      prefixLen: 3,
    })
  })

  it('ignores scene headers, URLs, times, and normal sentences', () => {
    expect(parseSpeakerPrefix('[Kos pagi]')).toBeNull()
    expect(parseSpeakerPrefix('https://example.com/test')).toBeNull()
    expect(parseSpeakerPrefix('10:30 sudah mulai ramai.')).toBeNull()
    expect(parseSpeakerPrefix('Jam 10:30 mereka berangkat.')).toBeNull()
    expect(parseSpeakerPrefix('Pagi itu hujan turun deras. Lalu dia keluar.')).toBeNull()
  })
})

describe('looksLikeScript', () => {
  it('identifies script chapters and ignores prose stories', () => {
    const script = [
      '[Warung kopi — sore]',
      'Tari: Mas, es kopi satu ya.',
      'Bima: Aku teh anget aja deh.',
      'Tari: Eh, jadi ketemu ibu kos?',
    ].join('\n\n')
    expect(looksLikeScript(script)).toBe(true)

    const prose = [
      'Aroma kopi masih tertinggal di warung itu.',
      '"Mas, es kopi satu ya," kata Tari pelan.',
      'Bima mengangguk sambil duduk.',
    ].join('\n\n')
    expect(looksLikeScript(prose)).toBe(false)
  })
})

describe('spokenTextForSentence', () => {
  it('skips scene headers and strips speaker labels only in script mode', () => {
    expect(spokenTextForSentence('[Warung kopi — sore]', true)).toBe('')
    expect(spokenTextForSentence('Tari: Halo, apa kabar?', true)).toBe('Halo, apa kabar?')
    expect(spokenTextForSentence('前台：你好！', true)).toBe('你好！')
    expect(spokenTextForSentence('Beneran nih?', true)).toBe('Beneran nih?')

    expect(spokenTextForSentence('[Warung kopi — sore]', false)).toBe('[Warung kopi — sore]')
    expect(spokenTextForSentence('Tari: Halo, apa kabar?', false)).toBe('Tari: Halo, apa kabar?')
  })
})

describe('speakerColorIndex', () => {
  it('is deterministic and case-insensitive within palette bounds', () => {
    const a = speakerColorIndex('Tari', 6)
    const b = speakerColorIndex(' tari ', 6)
    expect(a).toBe(b)
    expect(a).toBeGreaterThanOrEqual(0)
    expect(a).toBeLessThan(6)
  })
})
