import {
  inRotation,
  type Card,
  type Deck,
  type ListeningLog,
  type ReadingLog,
  type Review,
  type SavedStory,
} from '../db'
import { langCodeFor } from '../speech'
import { countByDay, currentStreak } from '../stats'
import { buildLexicon, countWords } from '../text'
import { DAY, formatAgo, normalizeDay, startOfDay } from '../time'
import {
  groupDecksByLanguage,
  readingSpeed,
  scopeListeningLogs,
  scopeReadingLogs,
} from './dashboard/progress'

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
  totalCards: number
  vocabCount: number
  knownCount: number
  dueCount: number
  storyCount: number
}

export interface HomeLanguageSummary {
  key: string
  label: string
  decks: HomeDeckItem[]
  primaryDeckId: number
  topDueDeckId: number | undefined
  streak: number
  todayWords: number
  todayReadSecs: number
  todayReviews: number
  words7d: number
  speedWpm: number | null
  vocabCount: number
  knownCount: number
  dueCount: number
  storyCount: number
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
  const groups = groupDecksByLanguage(raw.decks)

  const summaries: HomeLanguageSummary[] = groups.map((group) => {
    const deckIds = new Set(group.decks.map((d) => d.id))
    const deckById = new Map(group.decks.map((d) => [d.id, d]))
    const code = langCodeFor(group.label)

    const allCards = raw.cards.filter((c) => deckIds.has(c.deckId))
    const vocabCards = allCards.filter((c) => !c.ignored)
    const knownCount = vocabCards.filter((c) => c.known).length
    const dueCount = vocabCards.filter((c) => c.due <= now && inRotation(c)).length

    const reviews = raw.reviews.filter((r) => deckIds.has(r.deckId))
    const stories = raw.stories.filter((s) => deckIds.has(s.deckId))

    const scopedRead = scopeReadingLogs(raw.reading, deckIds, raw.decks, raw.stories)
    const scopedListen = scopeListeningLogs(raw.listening, deckIds, raw.decks)

    const reviewsPerDay = countByDay(reviews, (r) => r.ts)
    const todayReviews = reviewsPerDay.get(today) ?? 0
    const activeDays = new Set<number>(reviewsPerDay.keys())

    let todayWords = 0
    let todayReadSecs = 0
    let words7d = 0
    for (const r of scopedRead.rows) {
      const day = normalizeDay(r.day)
      if (r.seconds > 0 || (r.words ?? 0) > 0) activeDays.add(day)
      if (day === today) {
        todayWords += r.words ?? 0
        todayReadSecs += r.seconds
      }
      if (day >= weekStart && day <= today) {
        words7d += r.words ?? 0
      }
    }
    for (const l of scopedListen.rows) {
      if (l.seconds > 0) activeDays.add(normalizeDay(l.day))
    }

    const streak = currentStreak(activeDays, today)
    const speed = readingSpeed(scopedRead.rows, weekStart, today)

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

    const deckItems: HomeDeckItem[] = group.decks.map((deck) => {
      const dcAll = allCards.filter((c) => c.deckId === deck.id)
      const dcVocab = dcAll.filter((c) => !c.ignored)
      return {
        deck,
        totalCards: dcAll.length,
        vocabCount: dcVocab.length,
        knownCount: dcVocab.filter((c) => c.known).length,
        dueCount: dcVocab.filter((c) => c.due <= now && inRotation(c)).length,
        storyCount: stories.filter((s) => s.deckId === deck.id).length,
      }
    })

    const topDueDeck = [...deckItems].sort((a, b) => b.dueCount - a.dueCount)[0]
    const primaryDeckId =
      latestStories[0]?.deckId ??
      topDueDeck?.deck.id ??
      [...deckItems].sort((a, b) => b.totalCards - a.totalCards)[0]?.deck.id ??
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
      topDueDeckId: topDueDeck && topDueDeck.dueCount > 0 ? topDueDeck.deck.id : undefined,
      streak,
      todayWords,
      todayReadSecs,
      todayReviews,
      words7d,
      speedWpm: speed?.wpm ?? null,
      vocabCount: vocabCards.length,
      knownCount,
      dueCount,
      storyCount: stories.length,
      latestStories,
      lastActivity,
    }
  })

  return summaries.sort((a, b) => b.lastActivity - a.lastActivity)
}
