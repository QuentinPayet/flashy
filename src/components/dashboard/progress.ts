import type { BankCounts, Card, Deck, ListeningLog, ReadingLog, Review, SavedStory, Snapshot } from '../../db'
import { definable } from '../../glossary'
import { rootCandidates } from '../../lemma'
import { langCodeFor } from '../../speech'
import { buildLexicon, defKey, nameTokens, tokenizeWords } from '../../text'
import { getZhBaseWords } from '../../zhLexicon'
import { nextDay, normalizeDay, startOfDay } from '../../time'

/** The first day the reading clock counted only active reading (see
 *  `countsAsReading`). Before it, a story left on screen kept the clock running,
 *  so minutes from earlier days would make any speed worked out from them look
 *  far slower than it was. The fix shipped part-way through 27 October 2026, so
 *  the first whole clean day is the 28th. */
export const CLEAN_READING_FROM = new Date(2026, 9, 28).getTime()

export type DashboardScope =
  | { kind: 'all' }
  | { kind: 'language'; language: string }
  | { kind: 'deck'; deckId: number }

export interface LanguageGroup {
  key: string
  label: string
  decks: Deck[]
}

/** Canonical grouping key for a deck's language ("Mandarin Chinese" and "Chinese" → "zh"). */
export function languageKey(language: string): string {
  return langCodeFor(language) ?? language.trim().toLowerCase()
}

/** Group decks by normalized language key, preserving the first seen display label. */
export function groupDecksByLanguage(decks: Deck[]): LanguageGroup[] {
  const byKey = new Map<string, LanguageGroup>()
  for (const d of decks) {
    const key = languageKey(d.language)
    const label = d.language.trim() || d.language
    const existing = byKey.get(key)
    if (existing) existing.decks.push(d)
    else byKey.set(key, { key, label, decks: [d] })
  }
  return [...byKey.values()]
}

/** Resolve the set of deck IDs in scope, or `null` when viewing all decks. */
export function resolveScopeDeckIds(decks: Deck[], scope: DashboardScope): Set<number> | null {
  if (scope.kind === 'all') return null
  if (scope.kind === 'deck') return new Set([scope.deckId])
  const target = languageKey(scope.language)
  return new Set(decks.filter((d) => languageKey(d.language) === target).map((d) => d.id))
}

/** Segregate reading logs by deck/language. Uses explicit `byDeck` records whenever
 *  present, and falls back for legacy un-split rows only when attribution is
 *  unambiguous (1 deck existed) or proportionally weighted by stories opened on that day. */
export function scopeReadingLogs(
  reading: ReadingLog[],
  scopeDeckIds: Set<number> | null,
  decks: Deck[],
  stories: SavedStory[],
): { rows: ReadingLog[]; estimatedLegacy: boolean; unattributedSecs: number } {
  if (scopeDeckIds === null) {
    return { rows: reading, estimatedLegacy: false, unattributedSecs: 0 }
  }
  const rows: ReadingLog[] = []
  let estimatedLegacy = false
  let unattributedSecs = 0

  for (const r of reading) {
    const d = normalizeDay(r.day)
    const dayEnd = nextDay(d) - 1
    let secs = 0
    let wordsSum = 0
    let hasWordsField = false
    let recordedSecs = 0
    let recordedWords = 0

    if (r.byDeck) {
      for (const [idStr, entry] of Object.entries(r.byDeck)) {
        const id = Number(idStr)
        recordedSecs += entry.seconds ?? 0
        recordedWords += entry.words ?? 0
        if (scopeDeckIds.has(id)) {
          secs += entry.seconds ?? 0
          if (entry.words !== undefined) {
            wordsSum += entry.words
            hasWordsField = true
          }
        }
      }
    }

    const remSecs = Math.max(0, r.seconds - recordedSecs)
    const remWords = r.words !== undefined ? Math.max(0, r.words - recordedWords) : 0

    if (remSecs > 0 || remWords > 0) {
      // Check which decks had stories up to this day; if no stories existed yet,
      // fall back to which decks existed by this day.
      const storyDecks = new Set(stories.filter((s) => s.createdAt <= dayEnd).map((s) => s.deckId))
      const candidateDecks =
        storyDecks.size > 0
          ? storyDecks
          : new Set(decks.filter((dk) => startOfDay(dk.createdAt) <= d).map((dk) => dk.id))

      if (candidateDecks.size === 1) {
        const onlyDeck = [...candidateDecks][0]
        if (scopeDeckIds.has(onlyDeck)) {
          secs += remSecs
          if (r.words !== undefined) {
            wordsSum += remWords
            hasWordsField = true
          }
        }
      } else if (candidateDecks.size > 1) {
        const touched = stories.filter(
          (s) =>
            startOfDay(s.lastOpenedAt ?? s.createdAt) === d || startOfDay(s.createdAt) === d,
        )
        if (touched.length > 0) {
          const weights = new Map<number, number>()
          let totalWeight = 0
          for (const s of touched) {
            const w = s.wordsRead && s.wordsRead > 0 ? s.wordsRead : 1
            weights.set(s.deckId, (weights.get(s.deckId) ?? 0) + w)
            totalWeight += w
          }
          let inScopeWeight = 0
          for (const [id, w] of weights) if (scopeDeckIds.has(id)) inScopeWeight += w
          if (inScopeWeight > 0 && totalWeight > 0) {
            const share = inScopeWeight / totalWeight
            secs += Math.round(remSecs * share)
            if (r.words !== undefined) {
              wordsSum += Math.round(remWords * share)
              hasWordsField = true
            }
          }
          estimatedLegacy = true
        } else {
          unattributedSecs += remSecs
        }
      } else {
        unattributedSecs += remSecs
      }
    }

    if (r.words !== undefined && secs > 0) hasWordsField = true
    if (secs > 0 || (hasWordsField && wordsSum > 0)) {
      rows.push({
        day: d,
        seconds: secs,
        ...(hasWordsField ? { words: wordsSum } : {}),
      })
    }
  }

  return { rows, estimatedLegacy, unattributedSecs }
}

/** Segregate listening logs by deck/language. Uses explicit `byDeck` records
 *  and attributes legacy rows only when a single deck existed by that day. */
export function scopeListeningLogs(
  listening: ListeningLog[],
  scopeDeckIds: Set<number> | null,
  decks: Deck[],
): { rows: ListeningLog[]; unattributedSecs: number } {
  if (scopeDeckIds === null) return { rows: listening, unattributedSecs: 0 }
  const rows: ListeningLog[] = []
  let unattributedSecs = 0

  for (const r of listening) {
    const d = normalizeDay(r.day)
    let secs = 0
    let recordedSecs = 0

    if (r.byDeck) {
      for (const [idStr, s] of Object.entries(r.byDeck)) {
        const id = Number(idStr)
        recordedSecs += s
        if (scopeDeckIds.has(id)) secs += s
      }
    }

    const remSecs = Math.max(0, r.seconds - recordedSecs)
    if (remSecs > 0) {
      const eligible = decks.filter((dk) => startOfDay(dk.createdAt) <= d)
      if (eligible.length === 1) {
        if (scopeDeckIds.has(eligible[0].id)) secs += remSecs
      } else {
        unattributedSecs += remSecs
      }
    }

    if (secs > 0) rows.push({ day: d, seconds: secs })
  }

  return { rows, unattributedSecs }
}

/** Segregate daily word-bank snapshots by deck/language. Uses `byDeck` when present;
 *  for legacy snapshots without `byDeck`, keeps only days where exclusively
 *  in-scope decks had cards so multiple languages are never mixed. */
export function scopeSnapshots(
  snapshots: Snapshot[],
  scopeDeckIds: Set<number> | null,
  cards: Card[],
): Snapshot[] {
  if (scopeDeckIds === null) return snapshots
  const nonIgnored = cards.filter((c) => !c.ignored)
  const out: Snapshot[] = []

  for (const s of snapshots) {
    const d = normalizeDay(s.day)
    const dayEnd = nextDay(d) - 1

    if (s.byDeck) {
      const sum: BankCounts = { total: 0, new: 0, learning: 0, review: 0, known: 0 }
      for (const [idStr, counts] of Object.entries(s.byDeck)) {
        if (scopeDeckIds.has(Number(idStr))) {
          sum.total += counts.total
          sum.new += counts.new
          sum.learning += counts.learning
          sum.review += counts.review
          sum.known += counts.known
        }
      }
      const hadCards = nonIgnored.some(
        (c) => scopeDeckIds.has(c.deckId) && c.createdAt <= dayEnd,
      )
      if (sum.total > 0 || hadCards) {
        out.push({ day: d, ...sum })
      }
      continue
    }

    // Legacy snapshot without per-deck breakdown: emit only if every deck with
    // cards by `dayEnd` is inside `scopeDeckIds`.
    const activeDecks = new Set(
      nonIgnored.filter((c) => c.createdAt <= dayEnd).map((c) => c.deckId),
    )
    if (activeDecks.size > 0 && [...activeDecks].every((id) => scopeDeckIds.has(id))) {
      out.push({
        day: d,
        total: s.total,
        new: s.new,
        learning: s.learning,
        review: s.review,
        known: s.known,
      })
    }
  }

  return out
}

/** The day this view's history begins: the deck's creation, or the oldest
 *  deck's for all of them — pulled earlier by anything that predates it, since
 *  a deck restored from a backup or rebuilt from a CSV can be younger than its
 *  own cards and reviews. */
export function inceptionDay(
  raw: {
    decks: { id: number; createdAt: number }[]
    cards: Card[]
    reviews: Review[]
    reading: ReadingLog[]
    stories?: SavedStory[]
  },
  scopeDeckIds: Set<number> | null,
  today: number,
): number {
  const inScope = <T extends { deckId: number }>(xs: T[]) =>
    scopeDeckIds === null ? xs : xs.filter((x) => scopeDeckIds.has(x.deckId))
  const times = [
    ...(scopeDeckIds === null
      ? raw.decks
      : raw.decks.filter((d) => scopeDeckIds.has(d.id))
    ).map((d) => d.createdAt),
    ...inScope(raw.cards).map((c) => c.createdAt),
    ...inScope(raw.reviews).map((r) => r.ts),
    ...inScope(raw.stories ?? []).map((s) => s.createdAt),
    // Reading isn't split per deck in raw legacy logs, so only count it directly when unscoped.
    ...(scopeDeckIds === null ? raw.reading.map((r) => r.day) : []),
  ].filter((t) => Number.isFinite(t) && t > 0)
  if (times.length === 0) return today
  return Math.min(today, startOfDay(Math.min(...times)))
}

/** Days from `start` to `today`, both included, walked midnight to midnight. */
export function daysBetween(start: number, today: number): number {
  let n = 1
  for (let d = start; d < today; d = nextDay(d)) n++
  return n
}

/** The first day story words were counted. Every row written since then
 *  carries a `words` field, even a zero; rows from before it have none. */
export function wordsTrackedFrom(reading: ReadingLog[]): number | null {
  const days = reading.filter((r) => r.words !== undefined).map((r) => normalizeDay(r.day))
  return days.length > 0 ? Math.min(...days) : null
}

/** Reading speed over the days given, counting only days from
 *  `CLEAN_READING_FROM` on that have both words and time. A day spent
 *  re-reading adds minutes and no new words, so this is a floor on speed
 *  rather than an exact one. */
export function readingSpeed(
  reading: ReadingLog[],
  from: number,
  to: number,
): { wpm: number; days: number } | null {
  let words = 0
  let secs = 0
  let days = 0
  for (const r of reading) {
    const day = normalizeDay(r.day)
    if (day < Math.max(from, CLEAN_READING_FROM) || day > to) continue
    if (!r.words || r.seconds < 60) continue
    words += r.words
    secs += r.seconds
    days++
  }
  return secs > 0 ? { wpm: Math.round(words / (secs / 60)), days } : null
}

/** Words per minute, one point per calendar week from the clean start —
 *  weeks with nothing read are left out rather than drawn as zero. */
export function weeklySpeed(
  reading: ReadingLog[],
  from: number,
  today: number,
): { weekStart: number; wpm: number }[] {
  const weeks = new Map<number, { words: number; secs: number }>()
  for (const r of reading) {
    const day = normalizeDay(r.day)
    if (day < Math.max(from, CLEAN_READING_FROM) || day > today) continue
    if (!r.words || r.seconds < 60) continue
    const d = new Date(day)
    d.setDate(d.getDate() - d.getDay())
    const week = startOfDay(d.getTime())
    const w = weeks.get(week) ?? { words: 0, secs: 0 }
    w.words += r.words
    w.secs += r.seconds
    weeks.set(week, w)
  }
  return [...weeks.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([weekStart, w]) => ({ weekStart, wpm: Math.round(w.words / (w.secs / 60)) }))
}

/** How many words in every hundred of a story were not yet in the reader's
 *  bank when it was written. Measured against the cards that existed then, not
 *  now: against today's bank every old story would read as easy, and the
 *  number would say nothing about how reading has changed. Names, ignored
 *  words and numerals are nobody's vocabulary and count on neither side. */
export function newPer100(
  story: SavedStory,
  /** Deck word → when it entered the bank, for one deck. */
  addedAt: Map<string, number>,
  ignored: Set<string>,
  langCode: string | null,
): number | null {
  const names = nameTokens(story.characterNames, langCode)
  const lexicon =
    langCode === 'zh'
      ? buildLexicon({
          names: story.characterNames,
          glossary: (story.glossary ?? []).map((g) => g.word),
          deck: [...addedAt.keys(), ...ignored],
          base: getZhBaseWords(),
        })
      : undefined
  const cache = new Map<string, 'own' | 'new' | 'skip'>()
  let total = 0
  let fresh = 0
  for (const tok of tokenizeWords(story.story, langCode, lexicon)) {
    const key = defKey(tok)
    let kind = cache.get(key)
    if (kind === undefined) {
      if (!definable(key, langCode) || names.has(key)) kind = 'skip'
      else {
        const match = rootCandidates(key, langCode).find((c) => addedAt.has(c) || ignored.has(c))
        kind =
          match === undefined
            ? 'new'
            : ignored.has(match)
              ? 'skip'
              : addedAt.get(match)! <= story.createdAt
                ? 'own'
                : 'new'
      }
      cache.set(key, kind)
    }
    if (kind === 'skip') continue
    total++
    if (kind === 'new') fresh++
  }
  return total > 0 ? Math.round((fresh / total) * 1000) / 10 : null
}

/** New-words-per-hundred for every story in the window, oldest first. */
export function storyEase(
  stories: SavedStory[],
  cards: Card[],
  languageOf: (deckId: number) => string | undefined,
  from: number,
): { story: SavedStory; newPer100: number }[] {
  const byDeck = new Map<number, { addedAt: Map<string, number>; ignored: Set<string> }>()
  for (const c of cards) {
    const d = byDeck.get(c.deckId) ?? { addedAt: new Map(), ignored: new Set() }
    const key = defKey(c.word)
    if (c.ignored) d.ignored.add(key)
    else d.addedAt.set(key, Math.min(d.addedAt.get(key) ?? Infinity, c.createdAt))
    byDeck.set(c.deckId, d)
  }
  const out: { story: SavedStory; newPer100: number }[] = []
  for (const s of [...stories].sort((a, b) => a.createdAt - b.createdAt)) {
    if (s.createdAt < from) continue
    const deck = byDeck.get(s.deckId) ?? { addedAt: new Map(), ignored: new Set() }
    const n = newPer100(s, deck.addedAt, deck.ignored, langCodeFor(languageOf(s.deckId) ?? ''))
    if (n !== null) out.push({ story: s, newPer100: n })
  }
  return out
}
