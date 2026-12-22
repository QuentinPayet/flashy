import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db'
import { BUILD, buildLabel } from '../build'
import { suggestedMeaningLanguage } from '../meaningLanguage'
import { langCodeFor } from '../speech'
import { formatDuration, startOfToday } from '../time'
import { getZhBaseWords, loadZhBaseWords } from '../zhLexicon'
import { formatBankDay, useColumnPick } from './dashboard/chartUtils'
import { buildLanguageHomeSummaries, HOME_CHART_DAYS } from './homeSummary'
import { DeckLanguageFields } from './DeckLanguageFields'
import { Icon } from './Icon'

interface Props {
  onOpen: (deckId: number) => void
  onOpenStory: (deckId: number, storyId: number) => void
  onNewStory?: (deckId: number) => void
  onNewDialogue?: (deckId: number) => void
  onOpenPaste?: (deckId: number) => void
  /** Open the camera scanner (Chinese only). */
  onScan?: (deckId: number) => void
  onFavorites?: (langKey: string) => void
  onDashboard?: () => void
}

function MiniDayChart({
  title,
  days,
  values,
  today,
  color,
  summary,
  formatValue,
}: {
  title: string
  days: number[]
  values: number[]
  today: number
  color: string
  summary: string
  formatValue: (v: number) => string
}) {
  const { sel, ref, pick, clear } = useColumnPick(values.length)
  if (values.length === 0) return null

  const max = Math.max(...values, 1)
  const W = 280
  const H = 48
  const gap = 4
  const barW = (W - gap * (values.length - 1)) / values.length
  const pickedDay = sel !== null && sel < days.length ? days[sel] : undefined
  const pickedVal = sel !== null && sel < values.length ? values[sel] : undefined

  return (
    <div className="home-chart-card">
      <div className="home-chart-head">
        <span className="home-chart-title">{title}</span>
        {pickedDay !== undefined && pickedVal !== undefined ? (
          <button
            type="button"
            className="home-chart-val picked"
            onClick={clear}
            title="Reset selection"
          >
            {formatBankDay(pickedDay, today)} · {formatValue(pickedVal)}
          </button>
        ) : (
          <span className="home-chart-val">{summary}</span>
        )}
      </div>
      <svg
        ref={ref}
        viewBox={`0 0 ${W} ${H}`}
        className="home-chart-svg"
        preserveAspectRatio="none"
        onClick={(e) => pick(e.clientX)}
        onPointerMove={(e) => e.buttons === 1 && pick(e.clientX)}
      >
        {values.map((v, i) => {
          const isZero = v <= 0
          const h = isZero ? 2 : Math.max(4, (v / max) * (H - 4))
          const isSel = i === sel
          const isToday = i === values.length - 1
          return (
            <rect
              key={days[i] ?? i}
              x={i * (barW + gap)}
              y={H - h}
              width={barW}
              height={h}
              rx={1.5}
              fill={isZero ? 'var(--line)' : color}
              opacity={isZero ? 0.65 : isSel || isToday || sel === null ? 0.95 : 0.45}
            />
          )
        })}
      </svg>
      <div className="home-chart-foot">
        <span>{HOME_CHART_DAYS}d ago</span>
        <span>today</span>
      </div>
    </div>
  )
}

export function DeckList({
  onOpen,
  onOpenStory,
  onNewStory,
  onNewDialogue,
  onOpenPaste,
  onScan,
  onFavorites,
  onDashboard,
}: Props) {
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [language, setLanguage] = useState('English')
  // Follows the language being learned until it is chosen by hand.
  const [chosenMeaning, setMeaningLanguage] = useState<string | null>(null)
  const meaningLanguage = chosenMeaning ?? suggestedMeaningLanguage(language)
  const canCreate = !!name.trim() && !!meaningLanguage.trim()
  const [zhBaseWords, setZhBaseWords] = useState<Set<string> | null>(() => getZhBaseWords())

  const data = useLiveQuery(async () => {
    const [decks, cards, stories, reviews, reading, listening] = await Promise.all([
      db.decks.toArray(),
      db.cards.toArray(),
      db.stories.toArray(),
      db.reviews.toArray(),
      db.reading.toArray(),
      db.listening.toArray(),
    ])
    return { decks, cards, stories, reviews, reading, listening }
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

  const today = startOfToday()
  const summaries = useMemo(
    () => (data ? buildLanguageHomeSummaries(data, zhBaseWords) : []),
    [data, zhBaseWords],
  )

  async function createDeck() {
    const trimmed = name.trim()
    if (!trimmed || !canCreate) return
    const id = await db.decks.add({
      name: trimmed,
      language: language.trim() || 'Unknown',
      meaningLanguage: meaningLanguage.trim(),
      createdAt: Date.now(),
    })
    setCreating(false)
    setName('')
    setMeaningLanguage(null)
    onOpen(id)
  }

  if (!data) return null

  return (
    <>
      <div className="page-head">
        <h1>Home</h1>
        <span className="sub">
          {summaries.length > 0 &&
            `${summaries.length} ${summaries.length === 1 ? 'language' : 'languages'} · ${data.stories.length} ${data.stories.length === 1 ? 'story' : 'stories'}`}
        </span>
        <div className="actions">
          {onDashboard && (
            <button className="btn ghost small" onClick={onDashboard}>
              Dashboard
            </button>
          )}
          <button className="btn primary small" onClick={() => setCreating(true)}>
            New deck
          </button>
        </div>
      </div>

      {data.decks.length === 0 ? (
        <div className="empty">
          No decks yet. Create one to start collecting words and reading stories.
          <br />
          <button className="btn primary" onClick={() => setCreating(true)}>
            Create your first deck
          </button>
        </div>
      ) : (
        <div className="home-langs">
          {summaries.map((lang) => {
            const chartDays = lang.dailySeries.map((p) => p.day)
            const wordVals = lang.dailySeries.map((p) => p.words)
            const timeVals = lang.dailySeries.map((p) => p.seconds)
            return (
              <section key={lang.key} className="home-lang">
                <div className="home-lang-head">
                  <div className="home-lang-title">
                    <h2>{lang.label}</h2>
                    {lang.streak > 0 && <span className="home-streak">🔥 {lang.streak}d</span>}
                  </div>
                  <div className="home-lang-actions">
                    {onScan && langCodeFor(lang.label) === 'zh' && (
                      <button className="btn small" onClick={() => onScan(lang.primaryDeckId)}>
                        <Icon name="camera" /> Scan
                      </button>
                    )}
                    {onNewDialogue && (
                      <button
                        className="btn small"
                        onClick={() => onNewDialogue(lang.primaryDeckId)}
                      >
                        + Dialogue
                      </button>
                    )}
                    {onNewStory && (
                      <button
                        className="btn small"
                        onClick={() => onNewStory(lang.primaryDeckId)}
                      >
                        + Story
                      </button>
                    )}
                  </div>
                </div>

                <div className="home-metrics">
                  <div className="home-metric">
                    <strong>{lang.todayWords.toLocaleString()}</strong>
                    <span>words today</span>
                  </div>
                  <div className="home-metric">
                    <strong>{lang.totalWordsEver.toLocaleString()}</strong>
                    <span>words ever</span>
                  </div>
                  <div className="home-metric">
                    <strong>{lang.speedWpm !== null ? `${lang.speedWpm} wpm` : '—'}</strong>
                    <span>avg last 7d</span>
                  </div>
                </div>

                <div className="home-charts">
                  <MiniDayChart
                    title="Words / day"
                    days={chartDays}
                    values={wordVals}
                    today={today}
                    color="var(--accent)"
                    summary={`14d · ${lang.words14d.toLocaleString()}`}
                    formatValue={(v) => `${v.toLocaleString()}w`}
                  />
                  <MiniDayChart
                    title="Time / day"
                    days={chartDays}
                    values={timeVals}
                    today={today}
                    color="var(--green)"
                    summary={`14d · ${lang.secs14d > 0 ? formatDuration(lang.secs14d) : '0m'}`}
                    formatValue={(v) => (v > 0 ? formatDuration(v) : '0m')}
                  />
                </div>

                <div className="home-stories">
                  <div className="home-stories-head">
                    <span>Latest stories</span>
                    {lang.storyCount > lang.latestStories.length && (
                      <button
                        className="home-stories-all"
                        onClick={() => onOpen(lang.primaryDeckId)}
                      >
                        All {lang.storyCount} →
                      </button>
                    )}
                  </div>
                  {lang.latestStories.length > 0 ? (
                    <div className="home-story-list">
                      {lang.latestStories.map((s) => (
                        <button
                          key={s.id}
                          className="home-story-row"
                          onClick={() => onOpenStory(s.deckId, s.id)}
                        >
                          <div className="home-story-top">
                            <span className="home-story-title">
                              <Icon name="book" />
                              <span>{s.title}</span>
                            </span>
                            <span className={`home-story-kind${s.finished ? ' done' : ''}`}>
                              {s.finished ? '✓ Done' : s.kindLabel}
                            </span>
                          </div>
                          <div className="home-story-meta">
                            <span>{s.when}</span>
                            {s.pct != null && !s.finished && <span>· {s.pct}%</span>}
                            {lang.decks.length > 1 && s.deckName && <span>· {s.deckName}</span>}
                          </div>
                          {s.pct != null && !s.finished && (
                            <span className="home-story-bar">
                              <span style={{ width: `${s.pct}%` }} />
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="home-no-stories">
                      <span>No stories in {lang.label} yet.</span>
                      <div className="home-no-stories-btns">
                        {onNewDialogue && (
                          <button
                            className="btn small"
                            onClick={() => onNewDialogue(lang.primaryDeckId)}
                          >
                            ✦ Dialogue
                          </button>
                        )}
                        {onNewStory && (
                          <button
                            className="btn small"
                            onClick={() => onNewStory(lang.primaryDeckId)}
                          >
                            Write a story
                          </button>
                        )}
                        {onOpenPaste && (
                          <button
                            className="btn small ghost"
                            onClick={() => onOpenPaste(lang.primaryDeckId)}
                          >
                            Paste text
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                <div className="home-decks-row">
                  {onFavorites && lang.favoriteCount > 0 && (
                    <button
                      type="button"
                      className="home-deck-chip home-fav-chip"
                      onClick={() => onFavorites(lang.key)}
                    >
                      <Icon name="starFilled" className="home-fav-star" />
                      <span className="home-deck-name">
                        {lang.favoriteCount} {lang.favoriteCount === 1 ? 'favorite' : 'favorites'}
                      </span>
                      <span className="home-deck-meta">→</span>
                    </button>
                  )}
                  {lang.decks.map((d) => (
                    <button
                      key={d.deck.id}
                      className="home-deck-chip"
                      onClick={() => onOpen(d.deck.id)}
                    >
                      <span className="home-deck-name">{d.deck.name}</span>
                      <span className="home-deck-meta">→</span>
                    </button>
                  ))}
                </div>
              </section>
            )
          })}
        </div>
      )}

      {/* Which build is actually running. Worth having on screen: the app is a
          PWA, so what a phone is running can lag a deploy by a reload. */}
      <p className="build-stamp" title={`${BUILD.env} · built ${BUILD.builtAt}`}>
        {buildLabel()}
      </p>

      {creating && (
        <div className="overlay" onClick={() => setCreating(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>New deck</h2>
            <div className="field">
              <label htmlFor="deck-name">Name</label>
              <input
                id="deck-name"
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && createDeck()}
                placeholder="e.g. Everyday verbs"
              />
            </div>
            <DeckLanguageFields
              idPrefix="deck"
              language={language}
              meaningLanguage={meaningLanguage}
              onLanguage={setLanguage}
              onMeaningLanguage={setMeaningLanguage}
              onEnter={createDeck}
            />
            <div className="modal-actions">
              <button className="btn ghost" onClick={() => setCreating(false)}>
                Cancel
              </button>
              <button className="btn primary" onClick={createDeck} disabled={!canCreate}>
                Create
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
