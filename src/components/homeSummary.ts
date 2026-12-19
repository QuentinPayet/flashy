import {
  type Card,
  type Deck,
  type ListeningLog,
  type ReadingLog,
  type Review,
  type SavedStory,
} from '../db'
import { langCodeFor } from '../speech'
import { countByDay, currentStreak, studySecondsByDay } from '../stats'
import { buildLexicon, countWords } from '../text'
import { DAY, formatAgo, normalizeDay, prevDay, startOfDay } from '../time'
import {
  groupDecksByLanguage,
  readingSpeed,
  scopeListeningLogs,
  scopeReadingLogs,
} from './dashboard/progress'

export const HOME_CHART_DAYS = 14

export interface HomeDailyPoint {
  day: number
  words: number
  seconds: number
}

export interface HomeStoryItem {
  id: number
  deckId: number
  deckName: string
  title: string
  kindLabel: string
  pct: number | null
  finished: boolean
  when: string
  recency: number
}

export interface HomeDeckItem {
  deck: Deck
  storyCount: number
}

export interface HomeLanguageSummary {
  key: string
  label: string
  decks: HomeDeckItem[]
  primaryDeckId: number
  streak: number
  todayWords: number
  todaySecs: number
  totalWordsEver: number
  speedWpm: number | null
  dailySeries: HomeDailyPoint[]
  words14d: number
  secs14d: number
  storyCount: number
  favoriteCount: number
  latestStories: HomeStoryItem[]
  lastActivity: number
}

function storyKindLabel(s: SavedStory): string {
  if (s.kind === 'dialogue') return 'Dialogue'
  if (s.kind === 'learn') return 'Learn'
  if (s.kind === 'paste') return 'Pasted'
  if (s.parentId) return 'Serial'
  return 'Story'
}

export function buildLanguageHomeSummaries(
  raw: {
    decks: Deck[]
    cards: Card[]
    stories: SavedStory[]
    reviews: Review[]
    reading: ReadingLog[]
    listening: ListeningLog[]
  },
  zhBaseWords?: Set<string> | null,
  now = Date.now(),
): HomeLanguageSummary[] {
  const today = startOfDay(now)
  const weekStart = startOfDay(now - 6 * DAY)

  // Last 14 local midnights, oldest -> newest, ending at `today`.
  const chartDays: number[] = [today]
  for (let i = 1; i < HOME_CHART_DAYS; i++) chartDays.unshift(prevDay(chartDays[0]))

  const groups = groupDecksByLanguage(raw.decks)

  const summaries: HomeLanguageSummary[] = groups.map((group) => {
    const deckIds = new Set(group.decks.map((d) => d.id))
    const deckById = new Map(group.decks.map((d) => [d.id, d]))
    const code = langCodeFor(group.label)

    const allCards = raw.cards.filter((c) => deckIds.has(c.deckId))
    const reviews = raw.reviews.filter((r) => deckIds.has(r.deckId))
    const stories = raw.stories.filter((s) => deckIds.has(s.deckId))

    const scopedRead = scopeReadingLogs(raw.reading, deckIds, raw.decks, raw.stories)
    const scopedListen = scopeListeningLogs(raw.listening, deckIds, raw.decks)

    const reviewsPerDay = countByDay(reviews, (r) => r.ts)
    const studyByDay = studySecondsByDay(reviews)
    const activeDays = new Set<number>(reviewsPerDay.keys())

    const wordsByDay = new Map<number, number>()
    const secsByDay = new Map<number, number>(studyByDay)

    let totalWordsEver = 0
    for (const r of scopedRead.rows) {
      const day = normalizeDay(r.day)
      const w = r.words ?? 0
      totalWordsEver += w
      if (r.seconds > 0 || w > 0) activeDays.add(day)
      wordsByDay.set(day, (wordsByDay.get(day) ?? 0) + w)
      secsByDay.set(day, (secsByDay.get(day) ?? 0) + r.seconds)
    }
    for (const l of scopedListen.rows) {
      const day = normalizeDay(l.day)
      if (l.seconds > 0) activeDays.add(day)
      secsByDay.set(day, (secsByDay.get(day) ?? 0) + l.seconds)
    }

    const todayWords = wordsByDay.get(today) ?? 0
    const todaySecs = secsByDay.get(today) ?? 0
    const streak = currentStreak(activeDays, today)
    const speed = readingSpeed(scopedRead.rows, weekStart, today)

    const dailySeries: HomeDailyPoint[] = chartDays.map((day) => ({
      day,
      words: wordsByDay.get(day) ?? 0,
      seconds: secsByDay.get(day) ?? 0,
    }))
    const words14d = dailySeries.reduce((a, p) => a + p.words, 0)
    const secs14d = dailySeries.reduce((a, p) => a + p.seconds, 0)

    const deckWords = new Map<number, string[]>()
    for (const c of allCards) {
      const list = deckWords.get(c.deckId)
      if (list) list.push(c.word)
      else deckWords.set(c.deckId, [c.word])
    }

    const recencyOf = (s: SavedStory) => s.lastOpenedAt ?? s.createdAt
    const unfinished = stories
      .filter((s) => !s.finishedAt)
      .sort((a, b) => recencyOf(b) - recencyOf(a))
    const finished = stories
      .filter((s) => !!s.finishedAt)
      .sort((a, b) => recencyOf(b) - recencyOf(a))
    const pickedStories = [...unfinished, ...finished].slice(0, 3)

    const latestStories: HomeStoryItem[] = pickedStories.map((s) => {
      const lexicon =
        code === 'zh'
          ? buildLexicon({
              names: s.characterNames,
              glossary: (s.glossary ?? []).map((g) => g.word),
              deck: deckWords.get(s.deckId),
              base: zhBaseWords ?? undefined,
            })
          : undefined
      const total = Math.max(1, countWords(s.story, code, lexicon))
      const pos = s.bookmark ?? s.autoPosition
      const pct = pos != null ? Math.min(100, Math.round(((pos + 1) / total) * 100)) : null
      const recency = recencyOf(s)
      return {
        id: s.id,
        deckId: s.deckId,
        deckName: deckById.get(s.deckId)?.name ?? '',
        title: s.title,
        kindLabel: storyKindLabel(s),
        pct,
        finished: !!s.finishedAt,
        when: formatAgo(recency),
        recency,
      }
    })

    const deckItems: HomeDeckItem[] = group.decks.map((deck) => ({
      deck,
      storyCount: stories.filter((s) => s.deckId === deck.id).length,
    }))

    const primaryDeckId =
      latestStories[0]?.deckId ??
      [...group.decks].sort(
        (a, b) =>
          allCards.filter((c) => c.deckId === b.id).length -
          allCards.filter((c) => c.deckId === a.id).length,
      )[0]?.id ??
      group.decks[0].id

    const lastActivity = Math.max(
      0,
      ...stories.map(recencyOf),
      ...reviews.map((r) => r.ts),
      ...group.decks.map((d) => d.createdAt),
    )

    return {
      key: group.key,
      label: group.label,
      decks: deckItems,
      primaryDeckId,
      streak,
      todayWords,
      todaySecs,
      totalWordsEver,
      speedWpm: speed?.wpm ?? null,
      dailySeries,
      words14d,
      secs14d,
      storyCount: stories.length,
      favoriteCount: allCards.filter((c) => c.favorite).length,
      latestStories,
      lastActivity,
    }
  })

  return summaries.sort((a, b) => b.lastActivity - a.lastActivity)
}
