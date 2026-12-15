import { describe, expect, it } from 'vitest'
import type { Card, Deck, ListeningLog, ReadingLog, SavedStory, Snapshot } from '../../db'
import { nextDay, startOfDay } from '../../time'
import {
  CLEAN_READING_FROM,
  daysBetween,
  groupDecksByLanguage,
  inceptionDay,
  newPer100,
  readingSpeed,
  scopeListeningLogs,
  scopeReadingLogs,
  scopeSnapshots,
  storyEase,
  weeklySpeed,
  wordsTrackedFrom,
} from './progress'

const day = (y: number, m: number, d: number) => new Date(y, m - 1, d).getTime()
const TODAY = day(2026, 11, 20)

function card(word: string, createdAt: number, over: Partial<Card> = {}): Card {
  return { id: 0, deckId: 1, word, meaning: '', example: '', createdAt, state: 'new', due: 0, interval: 0, ease: 2.5, reps: 0, lapses: 0, ...over } as Card
}

function story(text: string, createdAt: number, over: Partial<SavedStory> = {}): SavedStory {
  return { id: 1, deckId: 1, title: 't', story: text, translation: '', glossary: [], createdAt, ...over }
}

describe('inceptionDay', () => {
  const raw = {
    decks: [
      { id: 1, createdAt: day(2026, 7, 10) + 5000 },
      { id: 2, createdAt: day(2026, 9, 1) },
    ],
    cards: [card('a', day(2026, 9, 3), { deckId: 2 })],
    reviews: [],
    reading: [{ day: day(2026, 7, 1), seconds: 60 }],
  }

  it('starts all decks at the oldest thing on record', () => {
    expect(inceptionDay(raw, null, TODAY)).toBe(day(2026, 7, 1))
  })

  it('starts one deck at its own creation, ignoring reading', () => {
    expect(inceptionDay(raw, new Set([1]), TODAY)).toBe(day(2026, 7, 10))
    expect(inceptionDay(raw, new Set([2]), TODAY)).toBe(day(2026, 9, 1))
  })

  it('moves earlier for cards older than their deck', () => {
    const r = { ...raw, cards: [card('a', day(2026, 8, 20), { deckId: 2 })] }
    expect(inceptionDay(r, new Set([2]), TODAY)).toBe(day(2026, 8, 20))
  })

  it('is today when there is nothing yet', () => {
    expect(inceptionDay({ decks: [], cards: [], reviews: [], reading: [] }, null, TODAY)).toBe(TODAY)
  })
})

describe('daysBetween', () => {
  it('counts both ends', () => {
    expect(daysBetween(TODAY, TODAY)).toBe(1)
    expect(daysBetween(day(2026, 11, 1), TODAY)).toBe(20)
  })
})

describe('wordsTrackedFrom', () => {
  it('is the first day a row carries a word count', () => {
    const rows: ReadingLog[] = [
      { day: day(2026, 7, 1), seconds: 100 },
      { day: day(2026, 7, 28), seconds: 100, words: 0 },
      { day: day(2026, 8, 2), seconds: 100, words: 400 },
    ]
    expect(wordsTrackedFrom(rows)).toBe(day(2026, 7, 28))
    expect(wordsTrackedFrom([{ day: day(2026, 7, 1), seconds: 1 }])).toBeNull()
  })
})

describe('readingSpeed', () => {
  const clean = CLEAN_READING_FROM
  const rows: ReadingLog[] = [
    // Before the clock fix: inflated time, never used.
    { day: day(2026, 10, 20), seconds: 3600, words: 300 },
    { day: clean, seconds: 600, words: 600 },
    { day: nextDay(clean), seconds: 300, words: 300 },
    // Under a minute, or no words: not a reading day.
    { day: nextDay(nextDay(clean)), seconds: 30, words: 100 },
  ]

  it('divides words by minutes over clean days only', () => {
    expect(readingSpeed(rows, day(2026, 1, 1), TODAY)).toEqual({ wpm: 60, days: 2 })
  })

  it('keeps to the window', () => {
    expect(readingSpeed(rows, nextDay(clean), TODAY)).toEqual({ wpm: 60, days: 1 })
    expect(readingSpeed(rows, TODAY, TODAY)).toBeNull()
  })

  it('groups by calendar week', () => {
    const weeks = weeklySpeed(
      [...rows, { day: day(2026, 11, 9), seconds: 600, words: 1200 }],
      day(2026, 1, 1),
      TODAY,
    )
    expect(weeks.map((w) => w.wpm)).toEqual([60, 120])
    expect(new Date(weeks[0].weekStart).getDay()).toBe(0)
  })
})

describe('newPer100', () => {
  const at = startOfDay(day(2026, 9, 1))
  const bank = new Map([
    ['kopi', at - 1],
    ['minum', at - 1],
    ['warung', at + 1], // added after the story: still new to it
  ])

  it('counts words that were not in the bank when the story was written', () => {
    // minum kopi di warung → "di" and "warung" are new: 2 in 4
    expect(newPer100(story('Minum kopi di warung.', at), bank, new Set(), 'id')).toBe(50)
  })

  it('credits a word through its root, and skips names and ignored words', () => {
    const s = story('Rian meminum kopi Grab.', at, { characterNames: ['Rian'] })
    expect(newPer100(s, bank, new Set(['grab']), 'id')).toBe(0)
  })

  it('measures each story against the bank of its own day', () => {
    const cards = [card('kopi', at - 1), card('warung', at + 1)]
    const ease = storyEase(
      [story('kopi warung', at + 2, { id: 2 }), story('kopi warung', at, { id: 1 })],
      cards,
      () => 'Indonesian',
      0,
    )
    expect(ease.map((e) => [e.story.id, e.newPer100])).toEqual([
      [1, 50],
      [2, 0],
    ])
  })
})

describe('dashboard scoping helpers', () => {
  const decks: Deck[] = [
    { id: 1, name: 'Indo Core', language: 'Indonesian', createdAt: day(2026, 8, 1) },
    { id: 2, name: 'Chinese Oral', language: 'Chinese', createdAt: day(2026, 11, 1) },
    { id: 3, name: 'Mandarin News', language: 'Mandarin', createdAt: day(2026, 11, 5) },
  ]

  it('groups decks by canonical language code', () => {
    const groups = groupDecksByLanguage(decks)
    expect(groups.map((g) => [g.key, g.decks.map((d) => d.id)])).toEqual([
      ['id', [1]],
      ['zh', [2, 3]],
    ])
  })

  it('segregates reading logs across explicit byDeck, single-deck legacy, multi-deck story split, and unattributed legacy', () => {
    const stories: SavedStory[] = [
      story('indo', day(2026, 9, 1), { id: 10, deckId: 1, wordsRead: 300, lastOpenedAt: day(2026, 11, 3) }),
      story('zh', day(2026, 11, 3), { id: 11, deckId: 2, wordsRead: 100 }),
    ]
    const reading: ReadingLog[] = [
      // Legacy day when only deck 1 had stories -> 100% deck 1, exact (not estimated)
      { day: day(2026, 9, 2), seconds: 300, words: 450 },
      // Legacy day when both decks had stories & both touched that day -> 3:1 proportional split
      { day: day(2026, 11, 3), seconds: 400, words: 400 },
      // Legacy day when multiple decks had stories, none opened -> unattributed
      { day: day(2026, 11, 4), seconds: 120, words: 0 },
      // Modern day with explicit per-deck split -> exact
      {
        day: day(2026, 11, 6),
        seconds: 500,
        words: 700,
        byDeck: {
          1: { seconds: 200, words: 250 },
          2: { seconds: 300, words: 450 },
        },
      },
    ]

    const idRes = scopeReadingLogs(reading, new Set([1]), decks, stories)
    expect(idRes.estimatedLegacy).toBe(true)
    expect(idRes.unattributedSecs).toBe(120)
    expect(idRes.rows).toEqual([
      { day: day(2026, 9, 2), seconds: 300, words: 450 },
      { day: day(2026, 11, 3), seconds: 300, words: 300 },
      { day: day(2026, 11, 6), seconds: 200, words: 250 },
    ])

    const zhRes = scopeReadingLogs(reading, new Set([2, 3]), decks, stories)
    expect(zhRes.estimatedLegacy).toBe(true)
    expect(zhRes.unattributedSecs).toBe(120)
    expect(zhRes.rows).toEqual([
      { day: day(2026, 11, 3), seconds: 100, words: 100 },
      { day: day(2026, 11, 6), seconds: 300, words: 450 },
    ])
  })

  it('segregates listening logs cleanly', () => {
    const listening: ListeningLog[] = [
      // Only deck 1 existed -> attributed to deck 1
      { day: day(2026, 9, 10), seconds: 180 },
      // Multi-deck without byDeck -> unattributed
      { day: day(2026, 11, 4), seconds: 90 },
      // Explicit byDeck -> exact
      { day: day(2026, 11, 6), seconds: 240, byDeck: { 1: 60, 2: 180 } },
    ]
    const zh = scopeListeningLogs(listening, new Set([2, 3]), decks)
    expect(zh.unattributedSecs).toBe(90)
    expect(zh.rows).toEqual([{ day: day(2026, 11, 6), seconds: 180 }])

    const id = scopeListeningLogs(listening, new Set([1]), decks)
    expect(id.unattributedSecs).toBe(90)
    expect(id.rows).toEqual([
      { day: day(2026, 9, 10), seconds: 180 },
      { day: day(2026, 11, 6), seconds: 60 },
    ])
  })

  it('segregates snapshots using byDeck and excludes multi-deck legacy snapshots', () => {
    const cards: Card[] = [
      card('kopi', day(2026, 9, 1), { deckId: 1 }),
      card('茶', day(2026, 11, 1), { deckId: 2 }),
    ]
    const snapshots: Snapshot[] = [
      // Legacy snapshot when only deck 1 had cards -> kept for deck 1, excluded for zh
      { day: day(2026, 9, 5), total: 10, new: 2, learning: 3, review: 2, known: 3 },
      // Legacy snapshot when both deck 1 & deck 2 had cards -> excluded from both scopes
      { day: day(2026, 11, 2), total: 110, new: 10, learning: 10, review: 10, known: 80 },
      // Explicit byDeck snapshot -> summed cleanly for each scope
      {
        day: day(2026, 11, 6),
        total: 150,
        new: 15,
        learning: 10,
        review: 15,
        known: 110,
        byDeck: {
          1: { total: 50, new: 5, learning: 5, review: 10, known: 30 },
          2: { total: 100, new: 10, learning: 5, review: 5, known: 80 },
        },
      },
    ]

    expect(scopeSnapshots(snapshots, new Set([1]), cards)).toEqual([
      { day: day(2026, 9, 5), total: 10, new: 2, learning: 3, review: 2, known: 3 },
      { day: day(2026, 11, 6), total: 50, new: 5, learning: 5, review: 10, known: 30 },
    ])
    expect(scopeSnapshots(snapshots, new Set([2, 3]), cards)).toEqual([
      { day: day(2026, 11, 6), total: 100, new: 10, learning: 5, review: 5, known: 80 },
    ])
  })
})
