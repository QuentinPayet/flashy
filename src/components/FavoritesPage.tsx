import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, inRotation, setCardFavorite, setCardStatus, type Card } from '../db'
import {
  groupFavoritesByLanguage,
  sortFavorites,
  type FavoriteSort,
} from '../favorites'
import { langCodeFor, speakIn, speechSupported, stopSpeaking } from '../speech'
import { CardEditor } from './CardEditor'
import { FavoriteButton } from './FavoriteButton'
import { Icon } from './Icon'

const LANG_KEY = 'flashy:fav-lang'

function loadSavedLang(): string | null {
  try {
    return localStorage.getItem(LANG_KEY)
  } catch {
    return null
  }
}

interface Props {
  /** Optional language key pre-selected when jumping from Home. */
  initialLang?: string
  onSelectLang?: (lang: string) => void
  onOpenDeck: (deckId: number) => void
  onStudySrs: (cardIds: number[], lang: string) => void
  onStudyFlip: (cardIds: number[], lang: string) => void
  onListen: (deckId: number, cardIds: number[], lang: string) => void
  onDialogue: (deckId: number, targetWords: string[]) => void
}

type StatusFilter = 'all' | 'studying' | 'known'

export function FavoritesPage({
  initialLang,
  onSelectLang,
  onOpenDeck,
  onStudySrs,
  onStudyFlip,
  onListen,
  onDialogue,
}: Props) {
  const [selectedLang, setSelectedLang] = useState<string | null>(
    () => initialLang ?? loadSavedLang(),
  )
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [sortBy, setSortBy] = useState<FavoriteSort>('recent')
  const [editing, setEditing] = useState<Card | null>(null)
  const [lastRemoved, setLastRemoved] = useState<{ id: number; word: string } | null>(null)

  useEffect(() => {
    if (initialLang) setSelectedLang(initialLang)
  }, [initialLang])

  useEffect(() => () => stopSpeaking(), [])

  const data = useLiveQuery(async () => {
    const [decks, cards] = await Promise.all([db.decks.toArray(), db.cards.toArray()])
    return { decks, cards }
  })

  const groups = useMemo(
    () => (data ? groupFavoritesByLanguage(data.decks, data.cards) : []),
    [data],
  )

  const activeGroup = useMemo(() => {
    if (groups.length === 0) return null
    if (selectedLang) {
      const hit = groups.find((g) => g.key === selectedLang)
      if (hit) return hit
    }
    return groups[0]
  }, [groups, selectedLang])

  function pickLang(key: string) {
    setSelectedLang(key)
    setSearch('')
    setStatusFilter('all')
    setLastRemoved(null)
    try {
      localStorage.setItem(LANG_KEY, key)
    } catch {
      // ignore private-mode storage failures
    }
    onSelectLang?.(key)
  }

  if (!data) return null

  const totalFavorites = groups.reduce((sum, g) => sum + g.cards.length, 0)
  const deckById = new Map(data.decks.map((d) => [d.id, d]))
  const langCode = activeGroup ? langCodeFor(activeGroup.label) : null
  const canSpeak = speechSupported && !!langCode

  async function speakWord(word: string) {
    stopSpeaking()
    await speakIn(word, langCode)
  }

  async function removeFavorite(card: Card) {
    await setCardFavorite([card.id], false)
    setLastRemoved({ id: card.id, word: card.word })
  }

  async function undoRemove() {
    if (!lastRemoved) return
    await setCardFavorite([lastRemoved.id], true)
    setLastRemoved(null)
  }

  const langCards = activeGroup?.cards ?? []
  const studyingCount = langCards.filter((c) => inRotation(c)).length
  const knownCount = langCards.filter((c) => c.known && !c.ignored).length
  const showStatusFilters = studyingCount > 0 && knownCount > 0
  const effectiveStatus: StatusFilter = showStatusFilters ? statusFilter : 'all'

  const byStatus =
    effectiveStatus === 'all'
      ? langCards
      : effectiveStatus === 'known'
        ? langCards.filter((c) => c.known && !c.ignored)
        : langCards.filter((c) => inRotation(c))

  const q = search.trim().toLowerCase()
  const matched = q
    ? byStatus.filter(
        (c) =>
          c.word.toLowerCase().includes(q) ||
          c.meaning.toLowerCase().includes(q) ||
          (c.roman?.toLowerCase().includes(q) ?? false) ||
          c.example.toLowerCase().includes(q) ||
          (c.notes?.toLowerCase().includes(q) ?? false),
      )
    : byStatus

  const sorted = sortFavorites(matched, sortBy)
  const anyLookups = langCards.some((c) => (c.lookups ?? 0) > 0)
  // Study sessions operate on the visible filtered set (or all favorites in this language).
  const studyable = sorted.filter((c) => !c.ignored)
  const studyIds = studyable.map((c) => c.id)

  return (
    <>
      <div className="page-head">
        <h1>Favorites</h1>
        <span className="sub">
          {totalFavorites === 0
            ? 'Words saved to study later'
            : `${totalFavorites} ${totalFavorites === 1 ? 'word' : 'words'} across ${groups.filter((g) => g.cards.length > 0).length} ${groups.filter((g) => g.cards.length > 0).length === 1 ? 'language' : 'languages'}`}
        </span>
      </div>

      {groups.length === 0 ? (
        <div className="empty">
          No decks yet. Create a deck on Home first, then star words anywhere in the app to collect
          them here.
        </div>
      ) : (
        <>
          <div className="filter-chips fav-lang-tabs" role="tablist" aria-label="Languages">
            {groups.map((g) => {
              const isActive = activeGroup?.key === g.key
              return (
                <button
                  key={g.key}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`filter-chip${isActive ? ' active' : ''}`}
                  onClick={() => pickLang(g.key)}
                >
                  {g.label}
                  <span className="filter-chip-count">{g.cards.length}</span>
                </button>
              )
            })}
          </div>

          {lastRemoved && (
            <div className="fav-undo-bar" role="status">
              <span>Removed “{lastRemoved.word}” from favorites.</span>
              <div className="fav-undo-actions">
                <button type="button" className="btn small" onClick={undoRemove}>
                  Undo
                </button>
                <button
                  type="button"
                  className="btn ghost small"
                  aria-label="Dismiss"
                  onClick={() => setLastRemoved(null)}
                >
                  <Icon name="x" />
                </button>
              </div>
            </div>
          )}

          {activeGroup && langCards.length === 0 ? (
            <div className="empty fav-empty">
              <div className="fav-empty-icon" aria-hidden="true">
                <Icon name="star" />
              </div>
              <p>
                No favorited {activeGroup.label} words yet.
              </p>
              <p className="note">
                Tap the star on any word while reading a story, reviewing flashcards, listening, or
                browsing your deck to save it here for focused study.
              </p>
              <button
                type="button"
                className="btn primary small"
                onClick={() => onOpenDeck(activeGroup.primaryDeckId)}
              >
                Open {activeGroup.label} deck
              </button>
            </div>
          ) : activeGroup ? (
            <>
              <div className="mode-row">
                <button
                  type="button"
                  className="btn accent"
                  disabled={studyIds.length === 0}
                  onClick={() => onStudySrs(studyIds, activeGroup.key)}
                >
                  Review ({studyIds.length})
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={studyIds.length === 0}
                  onClick={() => onStudyFlip(studyIds, activeGroup.key)}
                >
                  Flip through
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={studyIds.length === 0}
                  onClick={() => onListen(activeGroup.primaryDeckId, studyIds, activeGroup.key)}
                >
                  <Icon name="volume" /> Listen
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={studyable.length === 0}
                  title="Generate a realistic spoken dialogue using your favorited words"
                  onClick={() =>
                    onDialogue(
                      activeGroup.primaryDeckId,
                      studyable.slice(0, 12).map((c) => c.word),
                    )
                  }
                >
                  ✦ Dialogue
                </button>
              </div>

              <div className="toolbar">
                <input
                  className="search"
                  placeholder={`Search ${activeGroup.label} favorites…`}
                  aria-label={`Search ${activeGroup.label} favorites`}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>

              <div className="fav-controls-row">
                {showStatusFilters && (
                  <div className="filter-chips" role="group" aria-label="Filter by status">
                    <button
                      type="button"
                      className={`filter-chip${effectiveStatus === 'all' ? ' active' : ''}`}
                      onClick={() => setStatusFilter('all')}
                    >
                      All
                      <span className="filter-chip-count">{langCards.length}</span>
                    </button>
                    <button
                      type="button"
                      className={`filter-chip${effectiveStatus === 'studying' ? ' active' : ''}`}
                      onClick={() => setStatusFilter('studying')}
                    >
                      Studying
                      <span className="filter-chip-count">{studyingCount}</span>
                    </button>
                    <button
                      type="button"
                      className={`filter-chip${effectiveStatus === 'known' ? ' active' : ''}`}
                      onClick={() => setStatusFilter('known')}
                    >
                      Known
                      <span className="filter-chip-count">{knownCount}</span>
                    </button>
                  </div>
                )}

                <div className="sort-row">
                  <span className="sort-label">Sort</span>
                  <button
                    type="button"
                    className={`filter-chip${sortBy === 'recent' ? ' active' : ''}`}
                    onClick={() => setSortBy('recent')}
                  >
                    Recent
                  </button>
                  <button
                    type="button"
                    className={`filter-chip${sortBy === 'word' ? ' active' : ''}`}
                    onClick={() => setSortBy('word')}
                  >
                    A–Z
                  </button>
                  {anyLookups && (
                    <button
                      type="button"
                      className={`filter-chip${sortBy === 'lookups' ? ' active' : ''}`}
                      onClick={() => setSortBy('lookups')}
                    >
                      Most looked up
                    </button>
                  )}
                </div>
              </div>

              {sorted.length === 0 ? (
                <div className="empty">No favorited words match your search.</div>
              ) : (
                <div className="card-list">
                  {sorted.map((card, i) => {
                    const cardDeck = deckById.get(card.deckId)
                    return (
                      <div
                        className={`card-row${card.known ? ' is-known' : ''}${card.ignored ? ' is-ignored' : ''}`}
                        key={card.id}
                        style={{ animationDelay: `${Math.min(i, 12) * 25}ms` }}
                      >
                        <FavoriteButton
                          active={true}
                          word={card.word}
                          onToggle={() => void removeFavorite(card)}
                        />
                        <div className="card-body">
                          <div className="word">
                            {card.emoji && <span className="row-emoji">{card.emoji}</span>}
                            {card.word}
                            {card.roman && <span className="row-roman">{card.roman}</span>}
                            {canSpeak && (
                              <button
                                type="button"
                                className="speak-btn"
                                title="Pronounce"
                                aria-label={`Pronounce ${card.word}`}
                                onClick={() => void speakWord(card.word)}
                              >
                                <Icon name="volume" />
                              </button>
                            )}
                            {card.ignored ? (
                              <span className="state-pill ignored">ignored</span>
                            ) : card.known ? (
                              <span className="state-pill known">known</span>
                            ) : (
                              <span className={`state-pill ${card.state}`}>{card.state}</span>
                            )}
                            {activeGroup.decks.length > 1 && cardDeck && (
                              <button
                                type="button"
                                className="fav-deck-pill"
                                title={`Open deck “${cardDeck.name}”`}
                                onClick={() => onOpenDeck(cardDeck.id)}
                              >
                                {cardDeck.name}
                              </button>
                            )}
                            {(card.lookups ?? 0) > 0 && (
                              <span
                                className="lookups-badge"
                                title={`Looked up ${card.lookups}× while reading stories`}
                              >
                                👁 {card.lookups}
                              </span>
                            )}
                          </div>
                          <div className="meaning">{card.meaning}</div>
                          {card.example && <div className="example">{card.example}</div>}
                          {card.exampleTranslation && (
                            <div className="fav-example-tr">{card.exampleTranslation}</div>
                          )}
                          {card.notes && <div className="fav-notes">{card.notes}</div>}
                        </div>
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn ghost small"
                            onClick={() => setEditing(card)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn ghost small"
                            title={card.known ? 'Include in study again' : 'Mark as known'}
                            onClick={() =>
                              void setCardStatus([card.id], card.known ? 'inStudy' : 'known')
                            }
                          >
                            {card.known ? 'Study' : 'Known'}
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          ) : null}
        </>
      )}

      {editing && (
        <CardEditor
          deckId={editing.deckId}
          card={editing}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  )
}
