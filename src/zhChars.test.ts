import { afterEach, describe, expect, it } from 'vitest'
import type { Card, SavedStory } from './db'
import {
  clearZhCharCache,
  extractHanChars,
  findRelatedWords,
  getCachedZhChar,
  saveCachedZhChars,
} from './zhChars'

afterEach(() => {
  clearZhCharCache()
})

describe('extractHanChars', () => {
  it('extracts unique Han characters in order and skips punctuation/Latin/duplicates', () => {
    expect(extractHanChars('发炎')).toEqual(['发', '炎'])
    expect(extractHanChars('高高兴兴')).toEqual(['高', '兴'])
    expect(extractHanChars('OK好吗？')).toEqual(['好', '吗'])
    expect(extractHanChars('50块')).toEqual(['块'])
    expect(extractHanChars('hello')).toEqual([])
  })
})

describe('findRelatedWords', () => {
  it('collects non-ignored deck cards and glossary entries containing the character, prioritizing inStudy -> known -> new', () => {
    const cards: Card[] = [
      {
        id: 1,
        deckId: 1,
        word: '出发',
        meaning: 'set out',
        example: '',
        createdAt: 1,
        known: true,
        state: 'review',
        due: 0,
        interval: 10,
        ease: 2.5,
        reps: 2,
        lapses: 0,
      },
      {
        id: 2,
        deckId: 1,
        word: '发烧',
        meaning: 'have a fever',
        example: '',
        roman: 'fāshāo',
        createdAt: 1,
        state: 'learning',
        due: 0,
        interval: 1,
        ease: 2.5,
        reps: 1,
        lapses: 0,
      },
      {
        id: 3,
        deckId: 1,
        word: '发哥',
        meaning: 'name',
        example: '',
        ignored: true,
        createdAt: 1,
        state: 'new',
        due: 0,
        interval: 0,
        ease: 2.5,
        reps: 0,
        lapses: 0,
      },
    ]
    const glossary: SavedStory['glossary'] = [
      { word: '发炎', meaning: 'inflamed', isNew: true },
      { word: '发现', meaning: 'discover', isNew: true, roman: 'fāxiàn' },
      { word: '发烧', meaning: 'have a fever (dup)', isNew: true },
    ]
    const list = findRelatedWords('发', '发炎', cards, glossary)
    expect(list.map((x) => `${x.word}:${x.status}`)).toEqual([
      '发烧:inStudy',
      '出发:known',
      '发现:new',
    ])
  })
})

describe('zh character cache', () => {
  it('saves and retrieves character breakdown info in memory cache', () => {
    const map = new Map([
      [
        '炎',
        {
          char: '炎',
          pinyin: 'yán',
          meaning: 'flame; inflammation',
          components: '火 + 火',
          compounds: [{ word: '发炎', pinyin: 'fāyán', meaning: 'inflamed' }],
        },
      ],
    ])
    saveCachedZhChars(map)
    expect(getCachedZhChar('炎')?.meaning).toBe('flame; inflammation')
  })
})
