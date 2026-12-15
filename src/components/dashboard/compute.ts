import type { Card, Deck, ListeningLog, ReadingLog, Review, SavedStory, Snapshot } from '../../db'
import { langCodeFor } from '../../speech'
import { buildLexicon, countWords, defKey } from '../../text'
import { DAY, nextDay, normalizeDay, prevDay, startOfDay } from '../../time'
import {
  buildBankSeries,
  countByDay,
  currentStreak,
  deckStats,
  dueForecast,
  inferSessions,
  leeches,
  longestStreak,
  maturity,
  nextMilestone,
  retention,
  secondsPerAnswer,
  studySecondsByDay,
} from '../../stats'
import {
  type DashboardScope,
  daysBetween,
  groupDecksByLanguage,
  inceptionDay,
  readingSpeed,
  resolveScopeDeckIds,
  scopeListeningLogs,
  scopeReadingLogs,
  scopeSnapshots,
  storyEase,
  weeklySpeed,
  wordsTrackedFrom,
} from './progress'

/** A fixed number of days back from today, or everything since the deck (or
 *  the oldest deck) began. */
export type Range = number | 'all'

// ---------------------------------------------------------------- computation

export type RawData = {
  cards: Card[]
  reviews: Review[]
  decks: Deck[]
  snapshots: Snapshot[]
  stories: SavedStory[]
  reading: ReadingLog[]
  listening: ListeningLog[]
}

function summarizePractice(
  reviews: Review[],
  readingRows: ReadingLog[],
  listeningRows: ListeningLog[],
  days: number[],
  windowStart: number,
) {
  const reviewsPerDay = countByDay(reviews, (r) => r.ts)
  const studyByDay = studySecondsByDay(reviews)
  const readByDay = new Map<number, number>()
  const readWordsByDay = new Map<number, number>()
  let readWordsTotal = 0
  let readSecsAll = 0
  for (const r of readingRows) {
    const day = normalizeDay(r.day)
    readByDay.set(day, (readByDay.get(day) ?? 0) + r.seconds)
    readWordsByDay.set(day, (readWordsByDay.get(day) ?? 0) + (r.words ?? 0))
    readWordsTotal += r.words ?? 0
    readSecsAll += r.seconds
  }
  const listenByDay = new Map<number, number>()
  let listenSecsAll = 0
  for (const r of listeningRows) {
    const day = normalizeDay(r.day)
    listenByDay.set(day, (listenByDay.get(day) ?? 0) + r.seconds)
    listenSecsAll += r.seconds
  }

  // A day counts as active for any kind of practice (reviews, reading, or listening).
  const activeDaySet = new Set(reviewsPerDay.keys())
  for (const [day, secs] of readByDay) {
    if (secs > 0 || (readWordsByDay.get(day) ?? 0) > 0) activeDaySet.add(day)
  }
  for (const [day, secs] of listenByDay) if (secs > 0) activeDaySet.add(day)

  const timeSeries = days.map((day) => ({
    day,
    study: studyByDay.get(day) ?? 0,
    read: readByDay.get(day) ?? 0,
    listen: listenByDay.get(day) ?? 0,
  }))
  const readWordsSeries = days.map((day) => readWordsByDay.get(day) ?? 0)
  const readWordsInRange = readWordsSeries.reduce((a, b) => a + b, 0)
  let runningWords = 0
  for (const [day, w] of readWordsByDay) if (day < windowStart) runningWords += w
  const readWordsCumulative = readWordsSeries.map((w) => (runningWords += w))
  const timeTotals = timeSeries.reduce(
    (a, p) => ({ study: a.study + p.study, read: a.read + p.read, listen: a.listen + p.listen }),
    { study: 0, read: 0, listen: 0 },
  )
  const totalTimeSecs =
    [...studyByDay.values()].reduce((a, b) => a + b, 0) + readSecsAll + listenSecsAll

  return {
    reviewsPerDay,
    studyByDay,
    readByDay,
    readWordsByDay,
    listenByDay,
    activeDaySet,
    timeSeries,
    timeTotals,
    timeInRange: timeTotals.study + timeTotals.read + timeTotals.listen,
    totalTimeSecs,
    readWordsSeries,
    readWordsCumulative,
    readWordsInRange,
    readWordsTotal,
  }
}

export function compute(
  rawInput: RawData,
  range: Range,
  scope: DashboardScope = { kind: 'all' },
  zhBaseWords?: Set<string> | null,
) {
  // Ignored words (brand names, place names…) live in the deck only to keep
  // stories from flagging them as new. They are not vocabulary, so they are
  // dropped before anything here counts them — as known or as anything else.
  const raw: RawData = { ...rawInput, cards: rawInput.cards.filter((c) => !c.ignored) }
  const now = Date.now()
  const today = startOfDay(now)

  const languageGroups = groupDecksByLanguage(raw.decks)
  const scopeDeckIds = resolveScopeDeckIds(raw.decks, scope)
  const scoped = scopeDeckIds !== null
  const scopeLabel =
    scope.kind === 'all'
      ? 'All'
      : scope.kind === 'language'
        ? (languageGroups.find((g) => g.key === scope.language)?.label ?? scope.language)
        : (raw.decks.find((d) => d.id === scope.deckId)?.name ?? 'Deck')

  const rangeDays =
    range === 'all' ? daysBetween(inceptionDay(raw, scopeDeckIds, today), today) : range
  // The day axis is walked midnight to midnight rather than stepped by 24h,
  // so it stays on real midnights across DST.
  const days: number[] = [today]
  for (let i = 1; i < rangeDays; i++) days.unshift(prevDay(days[0]))
  const windowStart = days[0]

  const cards = scopeDeckIds === null ? raw.cards : raw.cards.filter((c) => scopeDeckIds.has(c.deckId))
  // Kept so the dashboard can say where the gap went. The deck screen counts
  // cards and the dashboard counts words; without this the two totals differ
  // by the ignored count and nothing on either screen says why.
  const ignoredCount = rawInput.cards.filter(
    (c) => c.ignored && (scopeDeckIds === null || scopeDeckIds.has(c.deckId)),
  ).length
  const allReviews =
    scopeDeckIds === null ? raw.reviews : raw.reviews.filter((r) => scopeDeckIds.has(r.deckId))
  const stories =
    scopeDeckIds === null ? raw.stories : raw.stories.filter((s) => scopeDeckIds.has(s.deckId))
  const rangeReviews = allReviews.filter((r) => r.ts >= windowStart)

  const scopedReading = scopeReadingLogs(raw.reading, scopeDeckIds, raw.decks, raw.stories)
  const scopedListening = scopeListeningLogs(raw.listening, scopeDeckIds, raw.decks)
  const scopedSnapshots = scopeSnapshots(raw.snapshots, scopeDeckIds, rawInput.cards)

  const practice = summarizePractice(
    allReviews,
    scopedReading.rows,
    scopedListening.rows,
    days,
    windowStart,
  )
  const sessions = inferSessions(allReviews)
  const readingDaysInRange = practice.readWordsSeries.filter((w) => w > 0).length
  const reviewDaysInRange = days.filter((d) => (practice.reviewsPerDay.get(d) ?? 0) > 0).length

  // --- grades per day, stacked
  const gradeSeries = days.map((day) => ({
    day,
    again: 0,
    hard: 0,
    good: 0,
    easy: 0,
  }))
  const gradeIndex = new Map(gradeSeries.map((p, i) => [p.day, i]))
  const gradeTotals = { again: 0, hard: 0, good: 0, easy: 0 }
  for (const r of rangeReviews) {
    const i = gradeIndex.get(startOfDay(r.ts))
    if (i !== undefined) gradeSeries[i][r.grade]++
    gradeTotals[r.grade]++
  }

  // --- heatmap: twelve weeks, or the whole range when that is longer,
  // aligned so each column is a calendar week
  const heatDays: { day: number; reviews: number; seconds: number }[] = []
  let heatStart = today
  for (let i = 0; i < 83; i++) heatStart = prevDay(heatStart)
  if (windowStart < heatStart) heatStart = windowStart
  for (let dow = new Date(heatStart).getDay(); dow > 0; dow--) heatStart = prevDay(heatStart)
  for (let d = heatStart; d <= today; d = nextDay(d)) {
    heatDays.push({
      day: d,
      reviews: practice.reviewsPerDay.get(d) ?? 0,
      seconds:
        (practice.studyByDay.get(d) ?? 0) +
        (practice.readByDay.get(d) ?? 0) +
        (practice.listenByDay.get(d) ?? 0),
    })
  }

  // --- hour of day
  const byHour = Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0, pass: 0 }))
  for (const r of allReviews) {
    const h = byHour[new Date(r.ts).getHours()]
    h.count++
    if (r.grade !== 'again') h.pass++
  }
  const hourCandidates = byHour.filter((h) => h.count >= 20)
  const bestHour =
    hourCandidates.length > 0
      ? hourCandidates
          .map((h) => ({ hour: h.hour, accuracy: Math.round((h.pass / h.count) * 100) }))
          .sort((a, b) => b.accuracy - a.accuracy)[0]
      : null

  // --- growth
  const addedByDay = countByDay(cards, (c) => c.createdAt)
  const addedSeries = days.map((d) => addedByDay.get(d) ?? 0)
  const addedInRange = addedSeries.reduce((a, b) => a + b, 0)
  const addedPerWeek = Math.round((addedInRange / rangeDays) * 7)

  const known = cards.filter((c) => c.known).length
  const milestone = nextMilestone(known)
  // Only project when there's real momentum behind the number.
  const knownPerDay = countKnownVelocity(cards, today)
  const projection =
    knownPerDay > 0.2
      ? {
          target: milestone.toLocaleString(),
          when: new Date(now + ((milestone - known) / knownPerDay) * DAY).toLocaleDateString(
            undefined,
            { month: 'long', year: 'numeric' },
          ),
        }
      : null

  // --- attention
  const overdue = cards
    .filter(
      (c) =>
        !c.known &&
        c.state === 'review' &&
        c.interval >= 1 &&
        now - c.due > c.interval * DAY,
    )
    .sort((a, b) => (now - b.due) / b.interval - (now - a.due) / a.interval)

  const forecast = dueForecast(cards, today, 30, now)
  const inRotation = cards.filter((c) => !c.known && c.state !== 'new').length
  const buckets = maturity(cards)

  const deckLanguage = new Map(raw.decks.map((d) => [d.id, d.language]))
  const deckWordsById = new Map<number, string[]>()
  for (const c of cards) {
    const list = deckWordsById.get(c.deckId)
    if (list) list.push(c.word)
    else deckWordsById.set(c.deckId, [c.word])
  }

  // --- stories (language-aware word count so Chinese counts real segmented words)
  const glossaryWords = new Set<string>()
  let storyWords = 0
  for (const s of stories) {
    const code = langCodeFor(deckLanguage.get(s.deckId) ?? '')
    const lexicon =
      code === 'zh'
        ? buildLexicon({
            names: s.characterNames,
            glossary: (s.glossary ?? []).map((g) => g.word),
            deck: deckWordsById.get(s.deckId),
            base: zhBaseWords ?? undefined,
          })
        : undefined
    storyWords += countWords(s.story, code, lexicon)
    for (const g of s.glossary) {
      const k = defKey(g.word)
      if (k) glossaryWords.add(k)
    }
  }
  const cardWords = new Set(cards.map((c) => defKey(c.word)).filter(Boolean))
  const glossaryToCards = [...glossaryWords].filter((k) => cardWords.has(k)).length
  const topicCounts = new Map<string, number>()
  for (const s of stories) if (s.topic) topicCounts.set(s.topic, (topicCounts.get(s.topic) ?? 0) + 1)
  const inProgress = stories
    .filter((s) => s.bookmark !== undefined)
    .sort((a, b) => (b.lastOpenedAt ?? b.createdAt) - (a.lastOpenedAt ?? a.createdAt))
    .slice(0, 5)

  // --- gaps
  const anyRoman = cards.some((c) => c.roman)
  const gaps = [
    { label: 'no example', count: cards.filter((c) => !c.example?.trim()).length },
    {
      label: 'no example translation',
      count: cards.filter((c) => c.example?.trim() && !c.exampleTranslation?.trim()).length,
    },
    { label: 'no emoji', count: cards.filter((c) => !c.emoji).length },
    ...(anyRoman ? [{ label: 'no romanization', count: cards.filter((c) => !c.roman).length }] : []),
  ].filter((g) => g.count > 0)

  const bestDayEntry = [...practice.reviewsPerDay.entries()].sort((a, b) => b[1] - a[1])[0]

  const scopedDecks =
    scopeDeckIds === null ? raw.decks : raw.decks.filter((d) => scopeDeckIds.has(d.id))
  const deckRows = deckStats(scopedDecks, cards, allReviews, stories, now).map((r) => {
    const ids = new Set([r.deck.id])
    const dr = scopeReadingLogs(raw.reading, ids, raw.decks, raw.stories)
    const dl = scopeListeningLogs(raw.listening, ids, raw.decks)
    const dp = summarizePractice(
      allReviews.filter((rev) => rev.deckId === r.deck.id),
      dr.rows,
      dl.rows,
      days,
      windowStart,
    )
    return {
      ...r,
      wordsRead: dp.readWordsTotal,
      timeInRange: dp.timeInRange,
    }
  })

  const languages = languageGroups.map((g) => {
    const ids = new Set(g.decks.map((d) => d.id))
    const lc = raw.cards.filter((c) => ids.has(c.deckId))
    return { language: g.label, cards: lc.length, known: lc.filter((c) => c.known).length }
  })

  const languageSummaries = languageGroups.map((g) => {
    const ids = new Set(g.decks.map((d) => d.id))
    const lc = raw.cards.filter((c) => ids.has(c.deckId))
    const lr = raw.reviews.filter((r) => ids.has(r.deckId))
    const ls = raw.stories.filter((s) => ids.has(s.deckId))
    const lrRange = lr.filter((r) => r.ts >= windowStart)
    const lRead = scopeReadingLogs(raw.reading, ids, raw.decks, raw.stories)
    const lListen = scopeListeningLogs(raw.listening, ids, raw.decks)
    const lp = summarizePractice(lr, lRead.rows, lListen.rows, days, windowStart)
    const lDeckRows = deckStats(g.decks, lc, lr, ls, now)
    return {
      key: g.key,
      label: g.label,
      deckIds: [...ids],
      cards: lc.length,
      known: lc.filter((c) => c.known).length,
      addedInRange: lc.filter((c) => c.createdAt >= windowStart).length,
      dueNow: lDeckRows.reduce((a, r) => a + r.dueNow, 0),
      reviewsInRange: lrRange.length,
      retention: retention(lrRange).overall,
      readWordsTotal: lp.readWordsTotal,
      readWordsInRange: lp.readWordsInRange,
      speed: readingSpeed(lRead.rows, windowStart, today),
      timeInRange: lp.timeInRange,
      studySecsInRange: lp.timeTotals.study,
      readSecsInRange: lp.timeTotals.read,
      listenSecsInRange: lp.timeTotals.listen,
      streak: currentStreak(lp.activeDaySet, today),
      stories: ls.length,
    }
  })

  const topDue = [...deckRows].sort((a, b) => b.dueNow - a.dueNow)[0]

  return {
    today,
    days,
    rangeDays,
    windowStart,
    heatLong: heatDays.length > 7 * 13,
    scoped,
    scopeLabel,
    hasMultipleLanguages: languageGroups.length > 1,
    languageGroups,
    languageSummaries,
    estimatedLegacyReading: scopedReading.estimatedLegacy,
    unattributedTimeSecs: scopedReading.unattributedSecs + scopedListening.unattributedSecs,
    cards,
    ignoredCount,
    allReviews,
    stories,
    states: {
      new: cards.filter((c) => c.state === 'new' && !c.known).length,
      learning: cards.filter((c) => c.state === 'learning' && !c.known).length,
      review: cards.filter((c) => c.state === 'review' && !c.known).length,
      known,
    },
    reviewsToday: practice.reviewsPerDay.get(today) ?? 0,
    reviewsInRange: rangeReviews.length,
    reviewDaysInRange,
    activeDays: days.filter((d) => practice.activeDaySet.has(d)).length,
    streak: currentStreak(practice.activeDaySet, today),
    bestStreak: longestStreak(practice.activeDaySet),
    bestDay: bestDayEntry ? { day: bestDayEntry[0], count: bestDayEntry[1] } : null,
    ret: retention(rangeReviews),
    studyTodaySecs: practice.studyByDay.get(today) ?? 0,
    totalTimeSecs: practice.totalTimeSecs,
    secsPerAnswer: secondsPerAnswer(sessions),
    heatmap: heatDays,
    byHour,
    bestHour,
    bankSeries: buildBankSeries(scopedSnapshots, cards, today, Math.max(rangeDays, 14)),
    historyDays: new Set(scopedSnapshots.map((s) => normalizeDay(s.day))).size,
    addedSeries,
    addedInRange,
    addedPerWeek,
    projection,
    gradeSeries,
    gradeTotals,
    timeSeries: practice.timeSeries,
    timeTotals: practice.timeTotals,
    timeInRange: practice.timeInRange,
    readWordsSeries: practice.readWordsSeries,
    readWordsCumulative: practice.readWordsCumulative,
    readWordsInRange: practice.readWordsInRange,
    wordsTrackedFrom: wordsTrackedFrom(scopedReading.rows),
    speed: readingSpeed(scopedReading.rows, windowStart, today),
    weeklySpeed: weeklySpeed(scopedReading.rows, windowStart, today),
    // Stories are measured against their own deck's bank, so the full card
    // list goes in, ignored words included — they are what tells a brand name
    // from a word the reader hasn't learned.
    storyEase: storyEase(
      stories,
      rawInput.cards,
      (id) => deckLanguage.get(id),
      windowStart,
    ),
    readWordsTotal: practice.readWordsTotal,
    readWordsPerReadingDay:
      readingDaysInRange > 0 ? Math.round(practice.readWordsInRange / readingDaysInRange) : 0,
    readingDaysInRange,
    forecast,
    forecastTotal: forecast.reduce((a, d) => a + d.count, 0),
    dueNow: forecast[0]?.count ?? 0,
    leeches: leeches(cards, allReviews),
    overdue,
    maturity: buckets,
    matureCount: buckets.filter((b) => b.mature).reduce((a, b) => a + b.count, 0),
    inRotation,
    deckRows,
    languages,
    milestone,
    storyWords,
    distinctGlossary: glossaryWords.size,
    glossaryToCards,
    threadCount: new Set(stories.filter((s) => s.parentId).map((s) => s.parentId)).size,
    topTopics: [...topicCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([t]) => t),
    inProgress,
    gaps,
    topDueDeckId: topDue && topDue.dueNow > 0 ? topDue.deck.id : undefined,
  }
}

export type Stats = ReturnType<typeof compute>

/** Words marked known per day, averaged over however much history exists —
 *  used to project when the next milestone lands. */
function countKnownVelocity(cards: Card[], today: number): number {
  const knownCards = cards.filter((c) => c.known)
  if (knownCards.length < 5) return 0
  const oldest = Math.min(...knownCards.map((c) => c.createdAt))
  const days = Math.max(7, (today - startOfDay(oldest)) / DAY)
  return knownCards.length / days
}

