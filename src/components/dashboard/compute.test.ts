import { afterEach, describe, expect, it, vi } from 'vitest'
import { compute, type RawData } from './compute'
import { CLEAN_READING_FROM } from './progress'
import { DAY, prevDay, startOfDay } from '../../time'

const NOW = new Date(2026, 11, 15, 11, 0).getTime()
const TODAY = startOfDay(NOW)
const YESTERDAY = prevDay(TODAY)
const TWO_DAYS_AGO = prevDay(YESTERDAY)

describe('dashboard compute segregation by language', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('completely segregates Indonesian and Chinese metrics across cards, reading, speed, listening, time, streaks, and pipeline', () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    expect(TODAY).toBeGreaterThan(CLEAN_READING_FROM)

    const raw: RawData = {
      decks: [
        { id: 1, name: 'Indonesian', language: 'Indonesian', createdAt: TWO_DAYS_AGO - 30 * DAY },
        { id: 2, name: 'Chinese HSK', language: 'Chinese', createdAt: TWO_DAYS_AGO },
      ],
      cards: [
        // 2 Indonesian cards (1 known, 1 ignored should be dropped)
        {
          id: 1,
          deckId: 1,
          word: 'minum',
          meaning: 'to drink',
          example: '',
          createdAt: TWO_DAYS_AGO - 10 * DAY,
          known: true,
          state: 'review',
          due: TODAY + 10 * DAY,
          interval: 30,
          ease: 2.5,
          reps: 4,
          lapses: 0,
        },
        {
          id: 2,
          deckId: 1,
          word: 'warung',
          meaning: 'stall',
          example: '',
          createdAt: TWO_DAYS_AGO,
          state: 'learning',
          due: TODAY - 1000,
          interval: 1,
          ease: 2.5,
          reps: 1,
          lapses: 0,
        },
        {
          id: 3,
          deckId: 1,
          word: 'Budi',
          meaning: 'name',
          example: '',
          createdAt: TWO_DAYS_AGO,
          ignored: true,
          state: 'new',
          due: TODAY,
          interval: 0,
          ease: 2.5,
          reps: 0,
          lapses: 0,
        },
        // 2 Chinese cards (one matching a glossary word "服务员")
        {
          id: 4,
          deckId: 2,
          word: '服务员',
          meaning: 'waiter',
          example: '服务员，你好！',
          exampleTranslation: 'Waiter, hello!',
          roman: 'fúwùyuán',
          createdAt: YESTERDAY,
          known: true,
          state: 'review',
          due: TODAY + 10 * DAY,
          interval: 25,
          ease: 2.5,
          reps: 3,
          lapses: 0,
        },
        {
          id: 5,
          deckId: 2,
          word: '取号',
          meaning: 'take a queue number',
          example: '',
          createdAt: TODAY,
          state: 'new',
          due: TODAY,
          interval: 0,
          ease: 2.5,
          reps: 0,
          lapses: 0,
        },
      ],
      reviews: [
        // Indonesian reviewed yesterday + today (only 'good')
        { id: 1, cardId: 2, deckId: 1, grade: 'good', ts: YESTERDAY + 3600_000, state: 'review', interval: 5 },
        { id: 2, cardId: 2, deckId: 1, grade: 'good', ts: TODAY + 3600_000, state: 'review', interval: 6 },
        // Chinese reviewed today only (1 'again')
        { id: 3, cardId: 4, deckId: 2, grade: 'again', ts: TODAY + 7200_000, state: 'review', interval: 25 },
      ],
      stories: [
        {
          id: 1,
          deckId: 1,
          title: 'Kopi Pagi',
          story: 'Saya minum kopi di warung.',
          translation: 'I drink coffee at the stall.',
          glossary: [{ word: 'minum', meaning: 'drink', isNew: false }],
          createdAt: TWO_DAYS_AGO,
        },
        {
          id: 2,
          deckId: 2,
          title: '去医院',
          story: '服务员，我要取号。',
          translation: 'Waiter, I want to take a number.',
          glossary: [
            { word: '服务员', meaning: 'waiter', isNew: false },
            { word: '取号', meaning: 'take a number', isNew: true },
          ],
          createdAt: YESTERDAY,
        },
      ],
      reading: [
        {
          day: YESTERDAY,
          seconds: 300,
          words: 500,
          byDeck: {
            1: { seconds: 120, words: 300 }, // 150 wpm
            2: { seconds: 180, words: 200 }, // 67 wpm
          },
        },
        {
          day: TODAY,
          seconds: 120,
          words: 100,
          byDeck: {
            2: { seconds: 120, words: 100 }, // 50 wpm (zh now: 300 words / 5 min = 60 wpm)
          },
        },
      ],
      listening: [
        {
          day: YESTERDAY,
          seconds: 150,
          byDeck: { 1: 90, 2: 60 },
        },
      ],
      snapshots: [
        {
          day: YESTERDAY,
          total: 3,
          new: 0,
          learning: 1,
          review: 0,
          known: 2,
          byDeck: {
            1: { total: 2, new: 0, learning: 1, review: 0, known: 1 },
            2: { total: 1, new: 0, learning: 0, review: 0, known: 1 },
          },
        },
      ],
    }

    const all = compute(raw, 30, { kind: 'all' })
    const id = compute(raw, 30, { kind: 'language', language: 'id' })
    const zh = compute(raw, 30, { kind: 'language', language: 'zh' })

    // Cards & retention
    expect(all.cards).toHaveLength(4)
    expect(id.cards).toHaveLength(2)
    expect(zh.cards).toHaveLength(2)
    expect(id.ret.overall).toBe(100)
    expect(zh.ret.overall).toBe(0)

    // Reading words, speed, and listening time are cleanly isolated
    expect(all.readWordsTotal).toBe(600)
    expect(id.readWordsTotal).toBe(300)
    expect(zh.readWordsTotal).toBe(300)
    expect(id.speed?.wpm).toBe(150)
    expect(zh.speed?.wpm).toBe(60)
    expect(id.timeTotals.read).toBe(120)
    expect(zh.timeTotals.read).toBe(300)
    expect(id.timeTotals.listen).toBe(90)
    expect(zh.timeTotals.listen).toBe(60)

    // Streaks are isolated per language (id active yesterday+today = 2; zh active yesterday+today = 2)
    expect(id.streak).toBe(2)
    expect(zh.streak).toBe(2)
    expect(id.reviewsToday).toBe(1)
    expect(zh.reviewsToday).toBe(1)

    // Chinese story words use lexicon segmentation rather than whitespace splitting (not 1)
    expect(zh.stories).toHaveLength(1)
    expect(zh.storyWords).toBeGreaterThanOrEqual(3)
    expect(zh.glossaryToCards).toBe(2)

    // Snapshots / word-bank pipeline isolated per scope
    expect(id.bankSeries.at(-1)?.total).toBe(2)
    expect(zh.bankSeries.at(-1)?.total).toBe(2)
    expect(zh.bankSeries.find((p) => p.day === YESTERDAY)?.total).toBe(1)

    // Language summaries match scoped metrics
    expect(all.languageSummaries).toHaveLength(2)
    const idSum = all.languageSummaries.find((l) => l.key === 'id')!
    const zhSum = all.languageSummaries.find((l) => l.key === 'zh')!
    expect(idSum.readWordsTotal).toBe(300)
    expect(zhSum.readWordsTotal).toBe(300)
    expect(idSum.speed?.wpm).toBe(150)
    expect(zhSum.speed?.wpm).toBe(60)
  })
})
