import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, favoritePatch, inRotation, setCardFavorite, type Card, type Deck } from '../db'
import { Flashcard } from './Flashcard'
import { useSettings } from '../useSettings'

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

export function StudyFlip({
  deckId,
  cardIds,
  exitLabel,
  onExit,
}: {
  deckId?: number
  /** Flip through an explicit list of cards (e.g. a Favorites collection). */
  cardIds?: number[]
  exitLabel?: string
  onExit: () => void
}) {
  const settings = useSettings()
  const deck = useLiveQuery(() => (deckId === undefined ? undefined : db.decks.get(deckId)), [deckId])
  const allDecks = useLiveQuery(
    () => (deckId === undefined ? db.decks.toArray() : Promise.resolve([] as Deck[])),
    [deckId],
  )
  const decksById = useMemo(
    () => new Map((allDecks ?? []).map((d) => [d.id, d])),
    [allDecks],
  )
  const [cards, setCards] = useState<Card[] | null>(null)
  const [index, setIndex] = useState(0)
  const [flipped, setFlipped] = useState(false)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      if (cardIds) {
        const found = await db.cards.bulkGet(cardIds)
        const list = found.filter((c): c is Card => !!c && !c.ignored)
        if (!cancelled) setCards(shuffle(list))
      } else if (deckId !== undefined) {
        const all = await db.cards.where('deckId').equals(deckId).toArray()
        if (!cancelled) setCards(shuffle(all.filter(inRotation)))
      } else if (!cancelled) {
        setCards([])
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckId, cardIds?.join(',')])

  function go(delta: number) {
    if (!cards) return
    setFlipped(false)
    setIndex((i) => Math.min(Math.max(i + delta, 0), cards.length))
  }

  async function toggleFavorite() {
    const cur = cards?.[index]
    if (!cur) return
    const nextFav = !cur.favorite
    const patch = favoritePatch(nextFav)
    await setCardFavorite([cur.id], nextFav)
    setCards((prev) =>
      prev ? prev.map((c) => (c.id === cur.id ? { ...c, ...patch } : c)) : prev,
    )
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === ' ') {
        e.preventDefault()
        setFlipped((f) => !f)
      } else if (e.key === 'ArrowRight') go(1)
      else if (e.key === 'ArrowLeft') go(-1)
      else if (e.key === 'f') void toggleFavorite()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (!cards) return null

  const current = cards[index]
  const doneLabel = exitLabel ?? 'Back to deck'

  if (!current) {
    return (
      <div className="study-done">
        <div className="big">✦</div>
        <h2>{cards.length === 0 ? 'Empty set' : 'End of set'}</h2>
        <p>
          {cards.length === 0
            ? 'No cards available to flip through.'
            : `You flipped through all ${cards.length} cards.`}
        </p>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
          {cards.length > 0 && (
            <button
              className="btn"
              onClick={() => {
                setCards(shuffle(cards))
                setIndex(0)
                setFlipped(false)
              }}
            >
              Shuffle again
            </button>
          )}
          <button className="btn primary" onClick={onExit}>
            {doneLabel}
          </button>
        </div>
      </div>
    )
  }

  const currentLanguage = deck?.language ?? decksById.get(current.deckId)?.language

  return (
    <div className="study-wrap">
      <div className="study-progress">
        <span>{index + 1}</span>
        <div className="progress-track">
          <div
            className="progress-fill"
            style={{ width: `${((index + 1) / cards.length) * 100}%` }}
          />
        </div>
        <span>{cards.length}</span>
      </div>

      <Flashcard
        card={current}
        flipped={flipped}
        onFlip={() => setFlipped((f) => !f)}
        dealKey={current.id}
        front={settings.reviewFront}
        mask={settings.maskExample}
        language={currentLanguage}
        onToggleFavorite={() => void toggleFavorite()}
      />

      <div className="grade-row">
        <button className="btn" onClick={() => go(-1)} disabled={index === 0}>
          ← Previous
        </button>
        <button className="btn primary" onClick={() => go(1)}>
          Next →
        </button>
      </div>
    </div>
  )
}
