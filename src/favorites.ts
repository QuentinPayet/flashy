import type { Card, Deck } from './db'
import { groupDecksByLanguage } from './components/dashboard/progress'

export type FavoriteSort = 'recent' | 'word' | 'lookups'

export interface FavoriteLanguageGroup {
  /** Normalized language key (e.g. "id", "zh", "fr"). */
  key: string
  /** Human-readable display label (e.g. "Bahasa Indonesia", "Mandarin Chinese"). */
  label: string
  decks: Deck[]
  /** Best deck to attribute language-level actions (e.g. Dialogue, Listen timer). */
  primaryDeckId: number
  /** Favorited cards belonging to any deck in this language. */
  cards: Card[]
}

/** Group all decks by language and attach each language's favorited cards.
 *  Every language the user has decks for appears so switching languages works
 *  even before its first word is starred; languages with favorites sort first. */
export function groupFavoritesByLanguage(
  decks: Deck[],
  cards: Card[],
): FavoriteLanguageGroup[] {
  const groups = groupDecksByLanguage(decks)
  const cardsByDeck = new Map<number, Card[]>()
  const totalByDeck = new Map<number, number>()
  for (const c of cards) {
    totalByDeck.set(c.deckId, (totalByDeck.get(c.deckId) ?? 0) + 1)
    if (!c.favorite) continue
    const list = cardsByDeck.get(c.deckId)
    if (list) list.push(c)
    else cardsByDeck.set(c.deckId, [c])
  }

  return groups
    .map((g) => {
      const favs: Card[] = []
      for (const d of g.decks) {
        const list = cardsByDeck.get(d.id)
        if (list) favs.push(...list)
      }
      // Prefer the deck with the most favorites, then the largest deck in the language.
      const primaryDeckId =
        [...g.decks].sort(
          (a, b) =>
            (cardsByDeck.get(b.id)?.length ?? 0) - (cardsByDeck.get(a.id)?.length ?? 0) ||
            (totalByDeck.get(b.id) ?? 0) - (totalByDeck.get(a.id) ?? 0),
        )[0]?.id ?? g.decks[0].id

      return {
        key: g.key,
        label: g.label,
        decks: g.decks,
        primaryDeckId,
        cards: favs,
      }
    })
    .sort((a, b) => {
      const aHas = a.cards.length > 0 ? 1 : 0
      const bHas = b.cards.length > 0 ? 1 : 0
      if (aHas !== bHas) return bHas - aHas
      const aLatest = Math.max(0, ...a.cards.map((c) => c.favoritedAt ?? c.createdAt))
      const bLatest = Math.max(0, ...b.cards.map((c) => c.favoritedAt ?? c.createdAt))
      if (aLatest !== bLatest) return bLatest - aLatest
      return a.label.localeCompare(b.label)
    })
}

/** Sort favorited cards according to the reader's chosen order. */
export function sortFavorites(cards: Card[], sortBy: FavoriteSort): Card[] {
  const copy = [...cards]
  if (sortBy === 'word') {
    return copy.sort((a, b) => a.word.localeCompare(b.word))
  }
  if (sortBy === 'lookups') {
    return copy.sort(
      (a, b) =>
        (b.lookups ?? 0) - (a.lookups ?? 0) ||
        (b.favoritedAt ?? b.createdAt) - (a.favoritedAt ?? a.createdAt) ||
        a.word.localeCompare(b.word),
    )
  }
  // 'recent': most recently starred first, falling back to createdAt then word.
  return copy.sort(
    (a, b) =>
      (b.favoritedAt ?? b.createdAt) - (a.favoritedAt ?? a.createdAt) ||
      a.word.localeCompare(b.word),
  )
}
