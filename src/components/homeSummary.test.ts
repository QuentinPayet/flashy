import { describe, expect, it } from 'vitest'
import { buildLanguageHomeSummaries, HOME_CHART_DAYS } from './homeSummary'
import { CLEAN_READING_FROM } from './dashboard/progress'
import { DAY, prevDay, startOfDay } from '../time'

const NOW = Math.max(CLEAN_READING_FROM + 30 * DAY, new Date(2026, 11, 15, 11, 0).getTime())
const TODAY = startOfDay(NOW)
const YESTERDAY = prevDay(TODAY)
const TWENTY_DAYS_AGO = startOfDay(TODAY - 20 * DAY)

describe('buildLanguageHomeSummaries', () => {
  it('computes today words, total words ever, last-7d speed, and isolated 14d daily words/time series per language', () => {
    const summaries = buildLanguageHomeSummaries(
      {
        decks: [
          { id: 1, name: 'Bahasa Indonesia', language: 'Indonesian', createdAt: YESTERDAY - 40 * DAY },
          { id: 2, name: 'Chinese', language: 'Chinese', createdAt: YESTERDAY - 30 * DAY },
        ],
        cards: [],
        stories: [
          {
            id: 10,
            deckId: 1,
            title: 'Kopi Pagi',
            story: 'Saya minum kopi di warung pagi ini.',
            translation: '',
            glossary: [],
            createdAt: YESTERDAY,
            lastOpenedAt: YESTERDAY + 1000,
            bookmark: 2,
          },
          {
            id: 20,
            deckId: 2,
            title: '去医院看病',
            kind: 'dialogue',
            story: '医生：你哪里不舒服？\n\n我：喉咙有点发炎。',
            translation: '',
            glossary: [{ word: '喉咙', meaning: 'throat', isNew: true }],
            createdAt: TODAY - 5000,
            lastOpenedAt: TODAY - 1000,
          },
          {
            id: 21,
            deckId: 2,
            title: '健身房办卡',
            kind: 'dialogue',
            story: '销售：您好，想办什么卡？',
            translation: '',
            glossary: [],
            createdAt: YESTERDAY,
            finishedAt: YESTERDAY + 5000,
          },
        ],
        reviews: [
          // First-answer study session estimate (8s) for Chinese today
          { id: 1, cardId: 99, deckId: 2, grade: 'good', ts: TODAY + 3600_000 },
        ],
        reading: [
          // Older log (outside 14d chart window & outside 7d speed window)
          {
            day: TWENTY_DAYS_AGO,
            seconds: 600,
            words: 1000,
            byDeck: {
              2: { seconds: 600, words: 1000 },
            },
          },
          // Yesterday
          {
            day: YESTERDAY,
            seconds: 180,
            words: 300,
            byDeck: {
              1: { seconds: 60, words: 120 }, // 120 wpm
              2: { seconds: 120, words: 180 },
            },
          },
          // Today
          {
            day: TODAY,
            seconds: 240,
            words: 480,
            byDeck: {
              1: { seconds: 60, words: 120 }, // 240 words / 2 min = 120 wpm over 7d
              2: { seconds: 180, words: 360 }, // (180 + 360) / 5 min = 108 wpm over 7d
            },
          },
        ],
        listening: [
          {
            day: TODAY,
            seconds: 90,
            byDeck: { 2: 90 },
          },
        ],
      },
      null,
      NOW,
    )

    expect(summaries).toHaveLength(2)

    // Chinese had the latest activity (TODAY), so it appears first
    const zh = summaries[0]
    expect(zh.key).toBe('zh')
    expect(zh.todayWords).toBe(360)
    // Today seconds: 180s reading + 90s listening + 8s review = 278s
    expect(zh.todaySecs).toBe(278)
    // Total words ever includes the 1,000 words from 20 days ago
    expect(zh.totalWordsEver).toBe(1540)
    expect(zh.speedWpm).toBe(108)
    expect(zh.dailySeries).toHaveLength(HOME_CHART_DAYS)
    expect(zh.dailySeries.at(-1)).toEqual({ day: TODAY, words: 360, seconds: 278 })
    expect(zh.dailySeries.at(-2)).toEqual({ day: YESTERDAY, words: 180, seconds: 120 })
    // 14d total excludes the 20-day-old row
    expect(zh.words14d).toBe(540)
    expect(zh.secs14d).toBe(398)
    expect(zh.latestStories[0].title).toBe('去医院看病')
    expect(zh.latestStories[0].kindLabel).toBe('Dialogue')
    expect(zh.latestStories[1].finished).toBe(true)

    const id = summaries[1]
    expect(id.key).toBe('id')
    expect(id.todayWords).toBe(120)
    expect(id.todaySecs).toBe(60)
    expect(id.totalWordsEver).toBe(240)
    expect(id.speedWpm).toBe(120)
    expect(id.dailySeries).toHaveLength(HOME_CHART_DAYS)
    expect(id.latestStories[0].pct).toBeGreaterThan(0)
  })
})
