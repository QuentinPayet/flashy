import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, setCardFavorite } from '../db'
import { langCodeFor } from '../speech'
import { FavoriteButton } from './FavoriteButton'
import { useSettings } from '../useSettings'
import { formatAgo, formatDuration } from '../time'
import { getZhBaseWords, loadZhBaseWords } from '../zhLexicon'
import { type Range, type Stats, compute } from './dashboard/compute'
import {
  CLEAN_READING_FROM,
  type DashboardScope,
  groupDecksByLanguage,
} from './dashboard/progress'
import {
  BarChart,
  Heatmap,
  Histogram,
  HourChart,
  PipelineChart,
  RangeBar,
  StackedBarChart,
  Stat,
  StateBar,
} from './dashboard/charts'
import { formatBankDay, formatHour } from './dashboard/chartUtils'
import { MATURE_DAYS } from '../stats'

const SCOPE_KEY = 'flashy:dash-scope'

function loadScope(): DashboardScope {
  try {
    const raw = localStorage.getItem(SCOPE_KEY)
    if (!raw) return { kind: 'all' }
    const parsed = JSON.parse(raw)
    if (parsed?.kind === 'language' && typeof parsed.language === 'string') {
      return { kind: 'language', language: parsed.language }
    }
    if (parsed?.kind === 'deck' && typeof parsed.deckId === 'number') {
      return { kind: 'deck', deckId: parsed.deckId }
    }
  } catch {
    /* ignore corrupt storage */
  }
  return { kind: 'all' }
}

const GRADES = ['again', 'hard', 'good', 'easy'] as const
const GRADE_LABEL: Record<(typeof GRADES)[number], string> = {
  again: 'Again',
  hard: 'Hard',
  good: 'Good',
  easy: 'Easy',
}

/** "12 Jul", with the year only when it isn't this one. */
function shortDate(ts: number): string {
  const d = new Date(ts)
  return d.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
  })
}

interface Props {
  onOpenDeck?: (deckId: number) => void
  onStudy?: (deckId: number) => void
  onDrill?: (cardIds: number[]) => void
  onOpenStory?: (deckId: number, storyId: number) => void
}

export function Dashboard({ onOpenDeck, onStudy, onDrill, onOpenStory }: Props) {
  const settings = useSettings()
  const [range, setRange] = useState<Range>(30)
  const [scope, setScope] = useState<DashboardScope>(loadScope)
  const [zhBaseWords, setZhBaseWords] = useState<Set<string> | null>(() => getZhBaseWords())

  function selectScope(next: DashboardScope) {
    setScope(next)
    try {
      localStorage.setItem(SCOPE_KEY, JSON.stringify(next))
    } catch {
      /* ignore storage failure */
    }
  }

  const data = useLiveQuery(async () => {
    const [cards, reviews, decks, snapshots, stories, reading, listening] = await Promise.all([
      db.cards.toArray(),
      db.reviews.toArray(),
      db.decks.toArray(),
      db.snapshots.toArray(),
      db.stories.toArray(),
      db.reading.toArray(),
      db.listening.toArray(),
    ])
    return { cards, reviews, decks, snapshots, stories, reading, listening }
  })

  const hasZh = !!data?.decks.some((d) => langCodeFor(d.language) === 'zh')
  useEffect(() => {
    if (!hasZh || zhBaseWords) return
    let live = true
    void loadZhBaseWords().then((w) => {
      if (live) setZhBaseWords(w)
    })
    return () => {
      live = false
    }
  }, [hasZh, zhBaseWords])

  const effectiveScope: DashboardScope = useMemo(() => {
    if (!data) return scope
    if (scope.kind === 'deck' && !data.decks.some((d) => d.id === scope.deckId)) {
      return { kind: 'all' }
    }
    if (
      scope.kind === 'language' &&
      !groupDecksByLanguage(data.decks).some((g) => g.key === scope.language)
    ) {
      return { kind: 'all' }
    }
    return scope
  }, [data, scope])

  const stats = useMemo(
    () => (data ? compute(data, range, effectiveScope, zhBaseWords) : null),
    [data, range, effectiveScope, zhBaseWords],
  )

  if (!data || !stats) return null
  const { decks } = data
  const scoped = stats.scoped
  const activeGroup =
    effectiveScope.kind === 'language'
      ? stats.languageGroups.find((g) => g.key === effectiveScope.language)
      : effectiveScope.kind === 'deck'
        ? stats.languageGroups.find((g) => g.decks.some((d) => d.id === effectiveScope.deckId))
        : undefined

  // How the chosen range reads in a sentence, and under the first bar of a
  // chart. Every number that depends on the range says which one it is.
  const rangeText =
    range === 'all' ? `since ${shortDate(stats.windowStart)}` : `in the last ${range} days`
  const rangeStart = range === 'all' ? shortDate(stats.windowStart) : `${range}d ago`
  const chartKey = `${effectiveScope.kind}:${effectiveScope.kind === 'language' ? effectiveScope.language : effectiveScope.kind === 'deck' ? effectiveScope.deckId : 'all'}:${range}`
  const studyDeckId =
    effectiveScope.kind === 'deck'
      ? effectiveScope.deckId
      : (stats.topDueDeckId ?? stats.deckRows[0]?.deck.id)

  return (
    <>
      <div className="page-head">
        <h1>
          Dashboard
          {scoped && <span className="scope-tag">{stats.scopeLabel}</span>}
        </h1>
      </div>

      <div className="dash-controls">
        {stats.languageGroups.length > 1 ? (
          <>
            <div className="filter-chips">
              <button
                className={`filter-chip${effectiveScope.kind === 'all' ? ' active' : ''}`}
                onClick={() => selectScope({ kind: 'all' })}
              >
                All
              </button>
              {stats.languageGroups.map((g) => {
                const isActive = activeGroup?.key === g.key
                return (
                  <button
                    key={g.key}
                    className={`filter-chip${isActive ? ' active' : ''}`}
                    onClick={() => selectScope({ kind: 'language', language: g.key })}
                  >
                    {g.label}
                  </button>
                )
              })}
            </div>
            {activeGroup && activeGroup.decks.length > 1 && (
              <div className="filter-chips sub">
                <button
                  className={`filter-chip${effectiveScope.kind === 'language' ? ' active' : ''}`}
                  onClick={() => selectScope({ kind: 'language', language: activeGroup.key })}
                >
                  All {activeGroup.label}
                </button>
                {activeGroup.decks.map((d) => (
                  <button
                    key={d.id}
                    className={`filter-chip${effectiveScope.kind === 'deck' && effectiveScope.deckId === d.id ? ' active' : ''}`}
                    onClick={() => selectScope({ kind: 'deck', deckId: d.id })}
                  >
                    {d.name}
                  </button>
                ))}
              </div>
            )}
          </>
        ) : (
          decks.length > 1 && (
            <div className="filter-chips">
              <button
                className={`filter-chip${effectiveScope.kind === 'all' ? ' active' : ''}`}
                onClick={() => selectScope({ kind: 'all' })}
              >
                All decks
              </button>
              {decks.map((d) => (
                <button
                  key={d.id}
                  className={`filter-chip${effectiveScope.kind === 'deck' && effectiveScope.deckId === d.id ? ' active' : ''}`}
                  onClick={() => selectScope({ kind: 'deck', deckId: d.id })}
                >
                  {d.name}
                </button>
              ))}
            </div>
          )
        )}

        <RangeBar value={range} onChange={setRange} />
      </div>

      <TodayCard
        stats={stats}
        goal={settings.dailyGoal}
        deckId={studyDeckId}
        onStudy={onStudy}
        onDrill={onDrill}
      />

      <div className="stat-grid">
        {/* "Words" is vocabulary, not rows in the deck: the deck screen's card
            count includes ignored words, so name them here or the two screens
            look like they disagree. */}
        <Stat
          label="Words"
          value={stats.cards.length}
          hint={[
            `${stats.states.known} known`,
            stats.addedInRange > 0 ? `+${stats.addedInRange} ${rangeText}` : null,
            stats.ignoredCount > 0 ? `${stats.ignoredCount} ignored` : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        />
        <Stat
          label="Reviews today"
          value={stats.reviewsToday}
          hint={stats.studyTodaySecs > 0 ? formatDuration(stats.studyTodaySecs) : undefined}
        />
        <Stat
          label="Day streak"
          value={stats.streak}
          suffix={stats.streak > 0 ? ' 🔥' : ''}
          hint={stats.bestStreak > stats.streak ? `best ${stats.bestStreak}` : undefined}
        />
        <Stat
          label="Remembered"
          value={stats.ret.overall === null ? '—' : `${stats.ret.overall}%`}
          hint={
            stats.ret.overallCount > 0
              ? `of ${stats.ret.overallCount} answers ${rangeText}`
              : `no answers ${rangeText}`
          }
        />
        <Stat
          label="Time spent"
          value={formatDuration(stats.timeInRange)}
          hint={`${rangeText} · reviewing, reading, listening`}
        />
      </div>

      {/* ---------- by language comparison ---------- */}

      {!scoped && stats.languageSummaries.length > 1 && (
        <section className="dash-section">
          <div className="eyebrow">
            By language
            <span className="eyebrow-note">tap a language to drill down</span>
          </div>
          <div className="lang-compare-grid">
            {stats.languageSummaries.map((l) => (
              <button
                key={l.key}
                type="button"
                className="lang-card"
                onClick={() => selectScope({ kind: 'language', language: l.key })}
              >
                <div className="lang-card-head">
                  <span className="lang-card-name">{l.label}</span>
                  <span className="lang-card-meta">
                    {l.streak > 0 && <span className="lang-card-streak">🔥 {l.streak}d</span>}
                    <span className="lang-card-arrow">Filter →</span>
                  </span>
                </div>
                <div className="lang-card-stats">
                  <div className="lang-card-metric">
                    <strong>
                      {l.known.toLocaleString()} / {l.cards.toLocaleString()}
                    </strong>
                    <span>known / words</span>
                  </div>
                  <div className="lang-card-metric">
                    <strong>{l.readWordsInRange.toLocaleString()}</strong>
                    <span>read {range === 'all' ? 'in all' : `${range}d`} · {l.readWordsTotal.toLocaleString()} total</span>
                  </div>
                  <div className="lang-card-metric">
                    <strong>{l.speed ? `${l.speed.wpm} wpm` : '—'}</strong>
                    <span>reading speed</span>
                  </div>
                  <div className="lang-card-metric">
                    <strong>{formatDuration(l.timeInRange)}</strong>
                    <span>time {range === 'all' ? 'total' : `${range}d`}</span>
                  </div>
                  <div className="lang-card-metric">
                    <strong>{l.stories}</strong>
                    <span>{l.stories === 1 ? 'story' : 'stories'}</span>
                  </div>
                  <div className="lang-card-metric">
                    <strong>{l.dueNow} due</strong>
                    <span>{l.retention !== null ? `${l.retention}% remembered` : 'no reviews'}</span>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* ---------- reading ---------- */}

      {stats.readWordsTotal > 0 && (
        <section className="dash-section">
          <div className="eyebrow">
            Reading progress
            <span className="eyebrow-note">
              {stats.readWordsTotal.toLocaleString()} words read in all ·{' '}
              {stats.readWordsInRange.toLocaleString()} {rangeText}
              {stats.readingDaysInRange > 0 &&
                ` · ${stats.readWordsPerReadingDay.toLocaleString()} a day on the ${stats.readingDaysInRange} ${stats.readingDaysInRange === 1 ? 'day' : 'days'} you read`}
            </span>
          </div>
          <BarChart
            key={`read-${chartKey}`}
            data={stats.readWordsCumulative}
            labelStart={rangeStart}
            labelEnd="today"
            describe={(i, v) => {
              const day = stats.days[i]
              const dayWords = stats.readWordsSeries[i] ?? 0
              if (day === undefined) return ''
              return `${formatBankDay(day, stats.today)} · ${dayWords.toLocaleString()} read that day · ${v.toLocaleString()} in total`
            }}
          />
          <p className="note">
            Your running total of story words read. Words count as you scroll, once per story —
            re-reading one doesn't count it again.
            {stats.wordsTrackedFrom !== null &&
              ` Counting began on ${shortDate(stats.wordsTrackedFrom)}; anything read before then isn't included.`}
            {scoped && stats.estimatedLegacyReading &&
              ' Earlier reading days logged before per-deck tracking started are split using the stories opened those days.'}
          </p>

          <div className="eyebrow" style={{ marginTop: '1.25rem' }}>
            Reading speed
            {stats.speed && (
              <span className="eyebrow-note">
                about {stats.speed.wpm} words a minute {rangeText}
              </span>
            )}
          </div>
          {stats.weeklySpeed.length >= 2 ? (
            <BarChart
              key={`speed-${chartKey}`}
              data={stats.weeklySpeed.map((w) => w.wpm)}
              labelStart={`week of ${shortDate(stats.weeklySpeed[0].weekStart)}`}
              labelEnd="this week"
              hint="Tap the chart to read a week"
              describe={(i, v) => {
                const w = stats.weeklySpeed[i]
                return w ? `Week of ${shortDate(w.weekStart)} · ${v} words a minute` : ''
              }}
            />
          ) : null}
          <p className="note">
            {stats.speed
              ? 'Rising bars mean you read faster. '
              : 'Your reading speed shows up here once you have a few days of reading. '}
            It only uses days from {shortDate(CLEAN_READING_FROM)}, when the reading clock started
            ignoring time you weren't actually reading. Days spent re-reading old stories pull it
            down a little.
            {!scoped && stats.hasMultipleLanguages &&
              ' Multiple languages are combined here — pick a language above to see its own reading speed.'}
          </p>
        </section>
      )}

      {stats.storyEase.length >= 2 && (
        <section className="dash-section">
          <div className="eyebrow">
            How hard your stories are
            <span className="eyebrow-note">new words in every 100, one bar per story</span>
          </div>
          <BarChart
            key={`ease-${chartKey}`}
            data={stats.storyEase.map((e) => e.newPer100)}
            labelStart={shortDate(stats.storyEase[0].story.createdAt)}
            labelEnd={shortDate(stats.storyEase[stats.storyEase.length - 1].story.createdAt)}
            hint="Tap the chart to read a story"
            describe={(i, v) => {
              const e = stats.storyEase[i]
              return e ? `${e.story.title} · ${shortDate(e.story.createdAt)} · ${v} new in every 100 words` : ''
            }}
          />
          <p className="note">
            Shorter bars mean easier reading. Each story is measured against the words you had
            when it was written, so it shows how hard it was for you then. Under 5 in 100 reads
            comfortably; above 10, most readers lose the thread. The difficulty you pick for a
            story moves this too.
            {!scoped && stats.hasMultipleLanguages &&
              ' Multiple languages are combined here — pick a language above to see its own difficulty curve.'}
          </p>
        </section>
      )}

      {stats.stories.length > 0 && (
        <section className="dash-section">
          <div className="eyebrow">
            Stories
            <span className="eyebrow-note">
              {stats.stories.length} written · {stats.storyWords.toLocaleString()} words ·{' '}
              {stats.distinctGlossary} distinct words met
            </span>
          </div>
          {stats.inProgress.length > 0 && (
            <div className="story-progress-list">
              {stats.inProgress.map((s) => (
                <button
                  key={s.id}
                  className="story-progress-row"
                  onClick={() => onOpenStory?.(s.deckId, s.id)}
                >
                  <span className="story-progress-title">{s.title}</span>
                  <span className="story-progress-meta">
                    {s.lastOpenedAt ? formatAgo(s.lastOpenedAt) : formatAgo(s.createdAt)}
                    {s.topic ? ` · ${s.topic}` : ''}
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className="state-legend">
            <span>
              <strong>{stats.threadCount}</strong> serialised{' '}
              {stats.threadCount === 1 ? 'thread' : 'threads'}
            </span>
            <span>
              <strong>{stats.glossaryToCards}</strong> story words became flashcards
            </span>
            {stats.topTopics.length > 0 && <span>Topics · {stats.topTopics.join(', ')}</span>}
          </div>
        </section>
      )}

      {/* ---------- consistency ---------- */}

      <section className="dash-section">
        <div className="eyebrow">Activity · {stats.heatLong ? rangeText : 'last 12 weeks'}</div>
        <Heatmap
          key={`heat-${chartKey}`}
          days={stats.heatmap}
          today={stats.today}
          labelStart={
            stats.heatLong && stats.heatmap.length > 0 ? shortDate(stats.heatmap[0].day) : undefined
          }
        />
      </section>

      {/* ---------- growth ---------- */}

      <section className="dash-section">
        <div className="eyebrow">
          Word bank · the learning pipeline
          {scoped && <span className="eyebrow-note">{stats.scopeLabel}</span>}
        </div>
        <PipelineChart key={`pipe-${chartKey}`} series={stats.bankSeries} today={stats.today} />
        {stats.historyDays < 2 && (
          <p className="note">
            History fills in once a day as snapshots are recorded for {scoped ? stats.scopeLabel : 'your decks'}.
          </p>
        )}
      </section>

      <section className="dash-section">
        <div className="eyebrow">
          Words added
          <span className="eyebrow-note">
            {stats.addedInRange} {rangeText} · {stats.addedPerWeek}/week
          </span>
        </div>
        <BarChart
          key={`added-${chartKey}`}
          data={stats.addedSeries}
          labelStart={rangeStart}
          labelEnd="today"
          describe={(i, v) => {
            const day = stats.days[i]
            if (day === undefined) return ''
            return `${formatBankDay(day, stats.today)} · ${v} ${v === 1 ? 'word' : 'words'} added`
          }}
        />
        {stats.projection && (
          <p className="note">
            At this pace you reach <strong>{stats.projection.target} words</strong> around{' '}
            {stats.projection.when}.
          </p>
        )}
      </section>

      {/* ---------- effort ---------- */}

      <section className="dash-section">
        <div className="eyebrow">
          Reviews per day
          <span className="eyebrow-note">
            {stats.reviewsInRange} answers · {stats.reviewDaysInRange} review{' '}
            {stats.reviewDaysInRange === 1 ? 'day' : 'days'}
          </span>
        </div>
        <StackedBarChart
          key={`grades-${chartKey}`}
          series={stats.gradeSeries}
          keys={GRADES}
          labels={GRADES.map((g) => GRADE_LABEL[g])}
          colors={['var(--red)', 'var(--amber)', 'var(--green)', 'var(--violet)']}
          labelStart={rangeStart}
          labelEnd="today"
        />
        <div className="state-legend">
          {GRADES.map((g, i) => (
            <span key={g}>
              <i
                className="dot"
                style={{
                  background: ['var(--red)', 'var(--amber)', 'var(--green)', 'var(--violet)'][i],
                }}
              />
              {GRADE_LABEL[g]} · {stats.gradeTotals[g]}
              {stats.reviewsInRange > 0 &&
                ` (${Math.round((stats.gradeTotals[g] / stats.reviewsInRange) * 100)}%)`}
            </span>
          ))}
        </div>
        {stats.gradeTotals.easy / Math.max(1, stats.reviewsInRange) > 0.45 && (
          <p className="note">
            Nearly half your answers are “Easy” — the scheduler may be pushing intervals out faster
            than your memory can back up. Reserve Easy for words that took no effort at all.
          </p>
        )}
      </section>

      <section className="dash-section">
        <div className="eyebrow">
          Time spent
          <span className="eyebrow-note">
            {formatDuration(stats.timeTotals.study)} reviewing ·{' '}
            {formatDuration(stats.timeTotals.read)} reading ·{' '}
            {formatDuration(stats.timeTotals.listen)} listening
          </span>
        </div>
        <StackedBarChart
          key={`time-${chartKey}`}
          series={stats.timeSeries}
          keys={['study', 'read', 'listen'] as const}
          labels={['reviewing', 'reading', 'listening']}
          colors={['var(--accent)', 'var(--green)', 'var(--violet)']}
          labelStart={rangeStart}
          labelEnd="today"
          format={(v) => formatDuration(v)}
        />
        <div className="state-legend">
          <span>
            <i className="dot" style={{ background: 'var(--accent)' }} /> Reviewing
          </span>
          <span>
            <i className="dot" style={{ background: 'var(--green)' }} /> Reading
          </span>
          <span>
            <i className="dot" style={{ background: 'var(--violet)' }} /> Listening
          </span>
        </div>
        <p className="note">
          Review time is estimated from the gaps between your answers; reading and listening are
          timed directly.
          {scoped && ` Scoped to ${stats.scopeLabel}.`}
          {scoped && stats.estimatedLegacyReading &&
            ' Earlier reading days logged before per-deck tracking started are split using the stories opened those days.'}
          {scoped && stats.unattributedTimeSecs > 0 &&
            ` ${formatDuration(stats.unattributedTimeSecs)} of older multi-deck time could not be assigned to one deck.`}
        </p>
      </section>

      {/* ---------- what's coming ---------- */}

      <section className="dash-section">
        <div className="eyebrow">
          Due forecast · next 30 days
          <span className="eyebrow-note">
            {stats.forecastTotal} cards
            {stats.secsPerAnswer !== null &&
              ` · about ${formatDuration(stats.forecastTotal * stats.secsPerAnswer)} of reviewing`}
          </span>
        </div>
        <BarChart
          key={`forecast-${chartKey}`}
          data={stats.forecast.map((d) => d.count)}
          labelStart="today"
          labelEnd="in 30d"
          accent
          hint="Tap the chart to read a day"
          describe={(i, v) => {
            const f = stats.forecast[i]
            return f ? `${formatBankDay(f.day, stats.today)} · ${v} ${v === 1 ? 'card' : 'cards'} due` : ''
          }}
        />
      </section>

      {/* ---------- what needs attention ---------- */}

      {stats.leeches.length > 0 && (
        <section className="dash-section">
          <div className="eyebrow">
            Words fighting back
            <span className="eyebrow-note">ranked by lapses, failed answers and story lookups</span>
          </div>
          <div className="leech-list">
            {stats.leeches.map(({ card, reasons }) => (
              <div key={card.id} className="leech-row-wrap">
                <button
                  type="button"
                  className="leech-row"
                  onClick={() => onOpenDeck?.(card.deckId)}
                  title="Open this word's deck"
                >
                  <span className="leech-word">
                    {card.emoji && <span className="leech-emoji">{card.emoji}</span>}
                    {card.word}
                  </span>
                  <span className="leech-meaning">{card.meaning}</span>
                  <span className="leech-reasons">{reasons.join(' · ')}</span>
                </button>
                <FavoriteButton
                  active={!!card.favorite}
                  word={card.word}
                  onToggle={() => void setCardFavorite([card.id], !card.favorite)}
                />
              </div>
            ))}
          </div>
          {onDrill && (
            <button
              className="btn primary drill-btn"
              onClick={() => onDrill(stats.leeches.map((l) => l.card.id))}
            >
              Drill these {stats.leeches.length} words
            </button>
          )}
        </section>
      )}

      {stats.overdue.length > 0 && (
        <section className="dash-section">
          <div className="eyebrow">
            Slipping away
            <span className="eyebrow-note">
              {stats.overdue.length} cards overdue by more than their own interval
            </span>
          </div>
          <p className="note no-top">
            The longer these wait, the more of them you'll have forgotten outright. Oldest:{' '}
            {stats.overdue
              .slice(0, 6)
              .map((c) => c.word)
              .join(', ')}
            {stats.overdue.length > 6 ? '…' : ''}
          </p>
          {onDrill && (
            <button
              className="btn drill-btn"
              onClick={() => onDrill(stats.overdue.slice(0, 30).map((c) => c.id))}
            >
              Rescue the {Math.min(30, stats.overdue.length)} most overdue
            </button>
          )}
        </section>
      )}

      {/* ---------- composition ---------- */}

      <section className="dash-section">
        <div className="eyebrow">Card states</div>
        <StateBar states={stats.states} total={stats.cards.length} />
        <div className="state-legend">
          <span>
            <i className="dot new" /> New · {stats.states.new}
          </span>
          <span>
            <i className="dot learning" /> Learning · {stats.states.learning}
          </span>
          <span>
            <i className="dot review" /> Review · {stats.states.review}
          </span>
          <span>
            <i className="dot known" /> Known · {stats.states.known}
          </span>
        </div>
      </section>

      {stats.maturity.some((b) => b.count > 0) && (
        <section className="dash-section">
          <div className="eyebrow">
            How well it's sticking
            <span className="eyebrow-note">
              {stats.matureCount} mature ({MATURE_DAYS}d+ interval) of {stats.inRotation} in
              rotation
            </span>
          </div>
          <Histogram buckets={stats.maturity} />
          {(stats.ret.youngCount > 0 || stats.ret.matureCount > 0) && (
            <div className="state-legend">
              <span>
                Young retention ·{' '}
                <strong>{stats.ret.young === null ? '—' : `${stats.ret.young}%`}</strong> (
                {stats.ret.youngCount})
              </span>
              <span>
                Mature retention ·{' '}
                <strong>{stats.ret.mature === null ? '—' : `${stats.ret.mature}%`}</strong> (
                {stats.ret.matureCount})
              </span>
            </div>
          )}
        </section>
      )}

      {/* ---------- decks ---------- */}

      {stats.deckRows.length > 1 && (
        <DeckTableSection
          rows={stats.deckRows}
          languages={!scoped ? stats.languages : []}
          onOpenDeck={onOpenDeck}
        />
      )}

      {/* ---------- records & gaps ---------- */}

      <section className="dash-section">
        <div className="eyebrow">Records</div>
        <div className="stat-grid">
          <Stat label="Longest streak" value={stats.bestStreak} suffix=" days" />
          <Stat
            label="Best day"
            value={stats.bestDay ? stats.bestDay.count : 0}
            hint={stats.bestDay ? formatAgo(stats.bestDay.day) : undefined}
          />
          <Stat label="Lifetime answers" value={stats.allReviews.length} />
          <Stat
            label="Total time"
            value={formatDuration(stats.totalTimeSecs)}
            hint="reviewing · reading · listening"
          />
          {stats.readWordsTotal > 0 && (
            <Stat
              label="Words read"
              value={stats.readWordsTotal.toLocaleString()}
              hint="in stories"
            />
          )}
          <Stat
            label="Next milestone"
            value={`${stats.states.known}/${stats.milestone}`}
            hint="words known"
          />
        </div>
        <div className="progress-track goal-track milestone-track">
          <div
            className="progress-fill"
            style={{ width: `${Math.min(100, (stats.states.known / stats.milestone) * 100)}%` }}
          />
        </div>
      </section>

      {/* ---------- more: useful now and then ---------- */}

      <details className="dash-more">
        <summary>More</summary>
        {stats.byHour.some((h) => h.count > 0) && (
          <section className="dash-section">
            <div className="eyebrow">
              When you study
              {stats.bestHour !== null && (
                <span className="eyebrow-note">
                  sharpest around {formatHour(stats.bestHour.hour)} · {stats.bestHour.accuracy}%
                  correct
                </span>
              )}
            </div>
            <HourChart hours={stats.byHour} />
          </section>
        )}

        {stats.deckRows.length === 1 && (
          <DeckTableSection rows={stats.deckRows} languages={[]} onOpenDeck={onOpenDeck} />
        )}

        {stats.gaps.length > 0 && (
          <section className="dash-section">
            <div className="eyebrow">
              Card gaps
              <span className="eyebrow-note">missing fields worth filling in</span>
            </div>
            <div className="gap-row">
              {stats.gaps.map((g) => (
                <div className="gap-chip" key={g.label}>
                  <span className="gap-count">{g.count}</span>
                  <span className="gap-label">{g.label}</span>
                </div>
              ))}
            </div>
          </section>
        )}
      </details>

      {stats.allReviews.length === 0 && (
        <p className="note">
          No reviews recorded yet — most of this fills in as you study{scoped ? ` ${stats.scopeLabel}` : ''}.
        </p>
      )}
    </>
  )
}

// ------------------------------------------------------------------ pieces

function DeckTableSection({
  rows,
  languages,
  onOpenDeck,
}: {
  rows: Stats['deckRows']
  languages: Stats['languages']
  onOpenDeck?: (deckId: number) => void
}) {
  return (
    <section className="dash-section">
      <div className="eyebrow">Decks</div>
      <div className="deck-table-wrap">
        <table className="deck-table">
          <thead>
            <tr>
              <th>Deck</th>
              <th>Words</th>
              <th>Known</th>
              <th>Due</th>
              <th>7d</th>
              <th>Retention</th>
              <th>Stories</th>
              <th>Read</th>
              <th>Last studied</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.deck.id}
                onClick={() => onOpenDeck?.(r.deck.id)}
                className={onOpenDeck ? 'clickable' : undefined}
              >
                <td>
                  <span className="deck-cell-name">{r.deck.name}</span>
                  <span className="deck-cell-lang">{r.deck.language}</span>
                </td>
                <td>{r.cards}</td>
                <td>
                  {r.cards > 0 ? `${Math.round((r.known / r.cards) * 100)}%` : '—'}
                  <span className="cell-sub">{r.known}</span>
                </td>
                <td className={r.dueNow > 0 ? 'hot' : undefined}>{r.dueNow || '—'}</td>
                <td>{r.reviews7d || '—'}</td>
                <td>{r.retention === null ? '—' : `${r.retention}%`}</td>
                <td>{r.stories || '—'}</td>
                <td>{r.wordsRead > 0 ? r.wordsRead.toLocaleString() : '—'}</td>
                <td>{r.lastStudied === null ? 'never' : formatAgo(r.lastStudied)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {languages.length > 1 && (
        <div className="state-legend">
          {languages.map((l) => (
            <span key={l.language}>
              <strong>{l.language}</strong> · {l.cards} {l.cards === 1 ? 'word' : 'words'},{' '}
              {l.known} known
            </span>
          ))}
        </div>
      )}
    </section>
  )
}

function TodayCard({
  stats,
  goal,
  deckId,
  onStudy,
  onDrill,
}: {
  stats: Stats
  goal: number
  deckId?: number
  onStudy?: (deckId: number) => void
  onDrill?: (cardIds: number[]) => void
}) {
  const goalMet = goal > 0 && stats.reviewsToday >= goal
  const message = goalMet
    ? 'Daily goal met — anything more is a bonus.'
    : stats.dueNow > 0
      ? `${stats.dueNow} ${stats.dueNow === 1 ? 'card is' : 'cards are'} waiting for you.`
      : stats.states.new > 0
        ? `Nothing due — but ${stats.states.new} new ${stats.states.new === 1 ? 'word is' : 'words are'} untouched.`
        : 'All caught up. Nothing due, nothing new.'

  return (
    <div className="today-card">
      <div className="today-main">
        <div className="today-headline">{message}</div>
        {goal > 0 && (
          <div className="goal-wrap dash-goal">
            <div className="goal-label">
              Daily goal · {stats.reviewsToday}/{goal}
              {goalMet ? ' — met! 🎯' : ''}
            </div>
            <div className="progress-track goal-track">
              <div
                className="progress-fill"
                style={{ width: `${Math.min(100, (stats.reviewsToday / goal) * 100)}%` }}
              />
            </div>
          </div>
        )}
      </div>
      <div className="today-actions">
        {deckId !== undefined && onStudy && (
          <button className="btn primary" onClick={() => onStudy(deckId)}>
            Study now
          </button>
        )}
        {stats.leeches.length > 0 && onDrill && (
          <button className="btn" onClick={() => onDrill(stats.leeches.map((l) => l.card.id))}>
            Drill {stats.leeches.length} hard words
          </button>
        )}
      </div>
    </div>
  )
}

