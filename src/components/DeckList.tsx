import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db'
import { BUILD, buildLabel } from '../build'
import { langCodeFor } from '../speech'
import { formatDuration } from '../time'
import { getZhBaseWords, loadZhBaseWords } from '../zhLexicon'
import { buildLanguageHomeSummaries } from './homeSummary'
import { Icon } from './Icon'

interface Props {
  onOpen: (deckId: number) => void
  onOpenStory: (deckId: number, storyId: number) => void
  onStudy?: (deckId: number) => void
  onNewStory?: (deckId: number) => void
  onNewDialogue?: (deckId: number) => void
  onOpenPaste?: (deckId: number) => void
  onDashboard?: () => void
}

export function DeckList({
  onOpen,
  onOpenStory,
  onStudy,
  onNewStory,
  onNewDialogue,
  onOpenPaste,
  onDashboard,
}: Props) {
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [language, setLanguage] = useState('Bahasa Indonesia')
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

  const summaries = useMemo(
    () => (data ? buildLanguageHomeSummaries(data, zhBaseWords) : []),
    [data, zhBaseWords],
  )

  async function createDeck() {
    const trimmed = name.trim()
    if (!trimmed) return
    const id = await db.decks.add({
      name: trimmed,
      language: language.trim() || 'Unknown',
      createdAt: Date.now(),
    })
    setCreating(false)
    setName('')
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
          {summaries.map((lang) => (
            <section key={lang.key} className="home-lang">
              <div className="home-lang-head">
                <div className="home-lang-title">
                  <h2>{lang.label}</h2>
                  {lang.streak > 0 && <span className="home-streak">🔥 {lang.streak}d</span>}
                </div>
                <div className="home-lang-actions">
                  {lang.dueCount > 0 && lang.topDueDeckId !== undefined && onStudy && (
                    <button
                      className="btn small primary"
                      onClick={() => onStudy(lang.topDueDeckId!)}
                    >
                      Study {lang.dueCount}
                    </button>
                  )}
                  {onNewDialogue && (
                    <button
                      className="btn small"
                      onClick={() => onNewDialogue(lang.primaryDeckId)}
                    >
                      Dialogue
                    </button>
                  )}
                  {onNewStory && (
                    <button
                      className="btn small"
                      onClick={() => onNewStory(lang.primaryDeckId)}
                    >
                      Story
                    </button>
                  )}
                </div>
              </div>

              <div className="home-metrics">
                <div className="home-metric">
                  <strong>
                    {lang.todayWords > 0
                      ? `${lang.todayWords.toLocaleString()} words`
                      : lang.todayReviews > 0
                        ? `${lang.todayReviews} reviews`
                        : '0 words'}
                  </strong>
                  <span>
                    today
                    {lang.todayReadSecs >= 60 ? ` · ${formatDuration(lang.todayReadSecs)}` : ''}
                  </span>
                </div>
                <div className="home-metric">
                  <strong>{lang.words7d.toLocaleString()} words</strong>
                  <span>7d read{lang.speedWpm ? ` · ${lang.speedWpm} wpm` : ''}</span>
                </div>
                <div className="home-metric">
                  <strong>
                    {lang.knownCount.toLocaleString()} / {lang.vocabCount.toLocaleString()}
                  </strong>
                  <span>known words</span>
                </div>
                <div className="home-metric">
                  <strong className={lang.dueCount > 0 ? 'hot' : undefined}>
                    {lang.dueCount > 0 ? `${lang.dueCount} due` : 'Caught up'}
                  </strong>
                  <span>
                    {lang.storyCount} {lang.storyCount === 1 ? 'story' : 'stories'}
                  </span>
                </div>
              </div>

              <div className="home-stories">
                <div className="home-stories-head">
                  <span>Latest stories</span>
                  {lang.storyCount > lang.latestStories.length && (
                    <button
                      className="home-stories-all"
                      onClick={() => onOpen(lang.primaryDeckId)}
                    >
                      All stories →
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
                          {s.pct != null && !s.finished && <span>· {s.pct}% read</span>}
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
                {lang.decks.map((d) => (
                  <button
                    key={d.deck.id}
                    className="home-deck-chip"
                    onClick={() => onOpen(d.deck.id)}
                  >
                    <span className="home-deck-name">{d.deck.name}</span>
                    <span className="home-deck-meta">
                      {d.totalCards} cards{d.dueCount > 0 ? ` · ${d.dueCount} due` : ''} →
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ))}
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
            <div className="field">
              <label htmlFor="deck-lang">Language</label>
              <input
                id="deck-lang"
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && createDeck()}
              />
            </div>
            <div className="modal-actions">
              <button className="btn ghost" onClick={() => setCreating(false)}>
                Cancel
              </button>
              <button className="btn primary" onClick={createDeck} disabled={!name.trim()}>
                Create
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
