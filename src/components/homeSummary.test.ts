import { describe, expect, it } from 'vitest'
import { buildLanguageHomeSummaries } from './homeSummary'
import { CLEAN_READING_FROM } from './dashboard/progress'
import { DAY, prevDay, startOfDay } from '../time'

const NOW = Math.max(CLEAN_READING_FROM + 10 * DAY, new Date(2026, 11, 15, 11, 0).getTime())
const TODAY = startOfDay(NOW)
const YESTERDAY = prevDay(TODAY)

describe('buildLanguageHomeSummaries', () => {
  it('groups metrics and latest stories cleanly per language', () => {
    const summaries = buildLanguageHomeSummaries(
      {
        decks: [
          { id: 1, name: 'Bahasa Indonesia', language: 'Indonesian', createdAt: YESTERDAY - 20 * DAY },
          { id: 2, name: 'Chinese', language: 'Chinese', createdAt: YESTERDAY - 10 * DAY },
        ],
        cards: [
          {
            id: 1,
            deckId: 1,
            word: 'kopi',
            meaning: 'coffee',
            example: '',
            createdAt: YESTERDAY,
            known: true,
            state: 'review',
            due: TODAY + DAY,
            interval: 10,
            ease: 2.5,
            reps: 2,
            lapses: 0,
          },
          {
            id: 2,
            deckId: 2,
            word: '发炎',
            meaning: 'inflamed',
            example: '',
            createdAt: TODAY,
            state: 'learning',
            due: TODAY - 1000,
            interval: 1,
            ease: 2.5,
            reps: 1,
            lapses: 0,
          },
        ],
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
        reviews: [],
        reading: [
          {
            day: TODAY,
            seconds: 180,
            words: 240,
            byDeck: {
              1: { seconds: 60, words: 120 },
              2: { seconds: 120, words: 120 },
            },
          },
        ],
        listening: [],
      },
      null,
      NOW,
    )

    expect(summaries).toHaveLength(2)
    // Chinese had the latest story activity (TODAY), so it appears first.
    expect(summaries[0].key).toBe('zh')
    expect(summaries[0].todayWords).toBe(120)
    expect(summaries[0].dueCount).toBe(1)
    expect(summaries[0].latestStories).toHaveLength(2)
    // Unfinished dialogue ranks ahead of finished one
    expect(summaries[0].latestStories[0].title).toBe('去医院看病')
    expect(summaries[0].latestStories[0].kindLabel).toBe('Dialogue')
    expect(summaries[0].latestStories[1].finished).toBe(true)

    expect(summaries[1].key).toBe('id')
    expect(summaries[1].knownCount).toBe(1)
    expect(summaries[1].dueCount).toBe(0)
    expect(summaries[1].latestStories[0].pct).toBeGreaterThan(0)
  })
})
