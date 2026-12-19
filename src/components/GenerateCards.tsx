import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, favoritePatch, newCardDefaults, setCardFavorite, statusPatch, type Deck } from '../db'
import {
  CARD_LEVELS,
  generateCards,
  ApiError,
  type CardLevel,
  type Suggestion,
} from '../ai'
import { langCodeFor, speakIn, speechSupported, stopSpeaking } from '../speech'
import { FavoriteButton } from './FavoriteButton'
import { Icon } from './Icon'

interface Props {
  deck: Deck
  onClose: () => void
  onMakeDialogue?: (opts: { topic: string; targetWords: string[] }) => void
}

type SuggestionState = 'pending' | 'added' | 'known' | 'blacklisted'

function formatError(e: unknown): string {
  if (e instanceof ApiError && e.status === 401) {
    return 'Your session expired — reload the page and sign in again.'
  }
  if (e instanceof ApiError && e.status === 429) {
    return 'Rate limited by the API — wait a moment and try again.'
  }
  return (e instanceof Error && e.message) || 'Generation failed. Please try again.'
}

export function GenerateCards({ deck, onClose, onMakeDialogue }: Props) {
  const langCode = langCodeFor(deck.language)
  const canSpeak = speechSupported && !!langCode
  const [topic, setTopic] = useState('')
  const [level, setLevel] = useState<CardLevel>(() => (langCode === 'zh' ? 'colloquial' : 'basics'))
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [suggestions, setSuggestions] = useState<Suggestion[] | null>(null)
  const [states, setStates] = useState<SuggestionState[]>([])
  const [createdIds, setCreatedIds] = useState<(number | undefined)[]>([])
  const [favorited, setFavorited] = useState<boolean[]>([])

  useEffect(() => () => stopSpeaking(), [])

  const existing = useLiveQuery(
    () => db.cards.where('deckId').equals(deck.id).toArray(),
    [deck.id],
  )
  const blacklist = useLiveQuery(
    () => db.blacklist.where('deckId').equals(deck.id).toArray(),
    [deck.id],
  )

  async function run() {
    setLoading(true)
    setError('')
    try {
      const cards = await generateCards({
        deck,
        existingWords: (existing ?? []).map((c) => c.word),
        blacklistedWords: (blacklist ?? []).map((b) => b.word),
        topic: topic || undefined,
        level,
      })
      setSuggestions(cards)
      setStates(cards.map(() => 'pending'))
      setCreatedIds(cards.map(() => undefined))
      setFavorited(cards.map(() => false))
    } catch (e) {
      setError(formatError(e))
    } finally {
      setLoading(false)
    }
  }

  async function loadMore() {
    if (!suggestions || loadingMore) return
    setLoadingMore(true)
    setError('')
    try {
      const seen = new Set(suggestions.map((s) => s.word.trim().toLowerCase()))
      const cards = await generateCards({
        deck,
        existingWords: [
          ...(existing ?? []).map((c) => c.word),
          ...suggestions.map((s) => s.word),
        ],
        blacklistedWords: (blacklist ?? []).map((b) => b.word),
        topic: topic || undefined,
        level,
      })
      const fresh = cards.filter((c) => !seen.has(c.word.trim().toLowerCase()))
      if (fresh.length === 0) {
        setError('No new suggestions came back — try adjusting the topic or level.')
        return
      }
      setSuggestions((prev) => [...(prev ?? []), ...fresh])
      setStates((prev) => [...prev, ...fresh.map((): SuggestionState => 'pending')])
      setCreatedIds((prev) => [...prev, ...fresh.map(() => undefined)])
      setFavorited((prev) => [...prev, ...fresh.map(() => false)])
    } catch (e) {
      setError(formatError(e))
    } finally {
      setLoadingMore(false)
    }
  }

  async function addCard(i: number, status: 'inStudy' | 'known', favorite = false) {
    const s = suggestions![i]
    const id = await db.cards.add({
      deckId: deck.id,
      word: s.word,
      meaning: s.meaning,
      example: s.example,
      exampleTranslation: s.exampleTranslation || undefined,
      emoji: s.emoji?.trim() || undefined,
      roman: s.roman?.trim() || undefined,
      ...newCardDefaults(),
      ...(status === 'known' ? statusPatch('known') : {}),
      ...(favorite ? favoritePatch(true) : {}),
    })
    setCreatedIds((prev) => prev.map((v, j) => (j === i ? id : v)))
    if (favorite) setFavorited((prev) => prev.map((v, j) => (j === i ? true : v)))
    setStates((prev) =>
      prev.map((st, j) => (j === i ? (status === 'known' ? 'known' : 'added') : st)),
    )
  }

  async function toggleSuggestionFavorite(i: number) {
    if (states[i] === 'blacklisted') return
    const existingId = createdIds[i]
    if (existingId != null) {
      const nextFav = !favorited[i]
      await setCardFavorite([existingId], nextFav)
      setFavorited((prev) => prev.map((v, j) => (j === i ? nextFav : v)))
    } else if (states[i] === 'pending') {
      await addCard(i, 'inStudy', true)
    }
  }

  async function blacklistWord(i: number) {
    const s = suggestions![i]
    await db.blacklist.add({ deckId: deck.id, word: s.word, createdAt: Date.now() })
    setStates((prev) => prev.map((st, j) => (j === i ? 'blacklisted' : st)))
  }

  async function addAllPending() {
    for (let i = 0; i < suggestions!.length; i++) {
      if (states[i] === 'pending') await addCard(i, 'inStudy')
    }
  }

  function pronounce(word: string) {
    stopSpeaking()
    void speakIn(word, langCode)
  }

  const pendingCount = states.filter((s) => s === 'pending').length
  const addedWords = (suggestions ?? [])
    .filter((_, i) => states[i] === 'added')
    .map((s) => s.word)
  const activeLevel = CARD_LEVELS.find((l) => l.id === level) ?? CARD_LEVELS[0]

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <h2>Suggest cards</h2>

        {suggestions === null ? (
          <>
            <div className="field">
              <label htmlFor="gen-topic">Topic or situation (optional)</label>
              <input
                id="gen-topic"
                autoFocus
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && !loading && run()}
                placeholder={
                  langCode === 'zh'
                    ? 'e.g. going to the hospital for a checkup, gym membership'
                    : 'e.g. going to the restaurant'
                }
              />
            </div>
            <div className="field">
              <label>Level</label>
              <div className="seg-control">
                {CARD_LEVELS.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    className={level === l.id ? 'on' : ''}
                    title={l.hint}
                    onClick={() => setLevel(l.id)}
                  >
                    {langCode === 'zh' ? l.zhLabel : l.label}
                  </button>
                ))}
              </div>
              <p className="note">{activeLevel.hint}</p>
            </div>
            <p className="note">
              Suggests 20 new {deck.language} words with example sentences, skipping words
              already in your deck and blacklisted words.
            </p>
            {error && <p className="note error-note">{error}</p>}
            <div className="modal-actions">
              <button className="btn ghost" onClick={onClose}>
                Cancel
              </button>
              <button className="btn accent" onClick={run} disabled={loading}>
                {loading ? 'Thinking…' : 'Generate 20 cards'}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="note" style={{ marginTop: 0 }}>
              {topic.trim() ? `Topic: “${topic.trim()}” · ` : ''}
              {langCode === 'zh' ? activeLevel.zhLabel : activeLevel.label} · Add the ones you
              want, mark basics as known, or skip words you never want suggested again.
            </p>
            <div className="suggestion-list">
              {suggestions.map((s, i) => (
                <div
                  key={`${s.word}-${i}`}
                  className={`suggestion${states[i] !== 'pending' ? ` ${states[i]}` : ''}`}
                  style={{ animationDelay: `${Math.min(i, 12) * 30}ms` }}
                >
                  <div className="s-main">
                    <div className="word">
                      {s.emoji && <span aria-hidden="true">{s.emoji} </span>}
                      {s.word}
                      {canSpeak && (
                        <button
                          type="button"
                          className="speak-btn"
                          title={`Pronounce ${s.word}`}
                          aria-label={`Pronounce ${s.word}`}
                          onClick={() => pronounce(s.word)}
                        >
                          <Icon name="volume" />
                        </button>
                      )}
                      {s.roman?.trim() && <span className="s-roman"> {s.roman.trim()}</span>}{' '}
                      <span className="s-meaning">— {s.meaning}</span>
                    </div>
                    <div className="example">{s.example}</div>
                    {s.exampleTranslation && (
                      <div className="s-translation">{s.exampleTranslation}</div>
                    )}
                  </div>
                  <div className="s-actions">
                    {states[i] !== 'blacklisted' && (
                      <FavoriteButton
                        active={!!favorited[i]}
                        word={s.word}
                        title={
                          favorited[i]
                            ? 'Remove from favorites'
                            : states[i] === 'pending'
                              ? 'Add to deck & save to favorites'
                              : 'Save to favorites'
                        }
                        onToggle={() => void toggleSuggestionFavorite(i)}
                      />
                    )}
                    {states[i] === 'pending' ? (
                      <>
                        <button
                          className="btn small primary"
                          onClick={() => addCard(i, 'inStudy')}
                        >
                          Add
                        </button>
                        <button
                          className="btn small ghost"
                          title="Already know this word — add as known so it isn't suggested or highlighted again"
                          onClick={() => addCard(i, 'known')}
                        >
                          Know
                        </button>
                        <button
                          className="btn small ghost danger"
                          title="Never suggest this word again"
                          onClick={() => blacklistWord(i)}
                        >
                          Skip
                        </button>
                      </>
                    ) : (
                      <span className={`s-tag ${states[i]}`}>
                        {states[i] === 'added'
                          ? 'Added ✓'
                          : states[i] === 'known'
                            ? 'Known ✓'
                            : 'Skipped'}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
            {error && <p className="note error-note">{error}</p>}
            <div className="modal-actions">
              <button
                className="btn ghost left"
                onClick={() => {
                  setSuggestions(null)
                  setStates([])
                  setError('')
                }}
              >
                ← New topic
              </button>
              <button className="btn ghost" onClick={loadMore} disabled={loadingMore}>
                {loadingMore ? 'Loading…' : '+ 20 more'}
              </button>
              {pendingCount > 0 && (
                <button className="btn" onClick={addAllPending}>
                  Add remaining ({pendingCount})
                </button>
              )}
              {onMakeDialogue && (topic.trim().length > 0 || addedWords.length > 0) && (
                <button
                  className="btn accent"
                  onClick={() => onMakeDialogue({ topic: topic.trim(), targetWords: addedWords })}
                >
                  ✦ Read dialogue
                </button>
              )}
              <button className="btn primary" onClick={onClose}>
                Done
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
