import { describe, expect, it } from 'vitest'
import { favoritePatch, type Card, type Deck } from './db'
import { groupFavoritesByLanguage, sortFavorites } from './favorites'

function deck(id: number, name: string, language: string): Deck {
  return { id, name, language, createdAt: id * 1000 }
}

function card(over: Partial<Card> & { id: number; deckId: number; word: string }): Card {
  return {
    meaning: 'meaning',
    example: '',
    state: 'new',
    due: 0,
    interval: 0,
    ease: 2.5,
    reps: 0,
    lapses: 0,
    createdAt: over.id * 1000,
    ...over,
  }
}

describe('favoritePatch', () => {
  it('sets favorite and stamps favoritedAt when starring', () => {
    const before = Date.now()
    const p = favoritePatch(true)
    expect(p.favorite).toBe(true)
    expect(p.favoritedAt).toBeGreaterThanOrEqual(before)
    expect(p.favoritedAt).toBeLessThanOrEqual(Date.now())
  })

  it('clears favorite and favoritedAt without touching status or schedule', () => {
    const p = favoritePatch(false)
    expect(p).toEqual({ favorite: false, favoritedAt: undefined })
    expect(p.known).toBeUndefined()
    expect(p.ignored).toBeUndefined()
    expect(p.state).toBeUndefined()
  })
})

describe('groupFavoritesByLanguage', () => {
  it('merges decks of the same language into one language bucket', () => {
    const decks = [
      deck(1, 'Core Indonesian', 'Bahasa Indonesia'),
      deck(2, 'Street Slang', 'Indonesian'),
      deck(3, 'HSK 3', 'Mandarin Chinese'),
    ]
    const cards = [
      card({ id: 1, deckId: 1, word: 'jalan', favorite: true, favoritedAt: 500 }),
      card({ id: 2, deckId: 2, word: 'santuy', favorite: true, favoritedAt: 900 }),
      card({ id: 3, deckId: 2, word: 'biasa', favorite: false }),
      card({ id: 4, deckId: 3, word: '天气', favorite: true, favoritedAt: 200 }),
    ]

    const groups = groupFavoritesByLanguage(decks, cards)
    expect(groups).toHaveLength(2)
    // Indonesian has the most recently favorited word (900 > 200)
    expect(groups[0].key).toBe('id')
    expect(groups[0].decks.map((d) => d.id)).toEqual([1, 2])
    expect(groups[0].cards.map((c) => c.word)).toEqual(['jalan', 'santuy'])
    expect(groups[1].key).toBe('zh')
    expect(groups[1].cards.map((c) => c.word)).toEqual(['天气'])
  })

  it('keeps languages without favorites after languages that have favorites', () => {
    const decks = [
      deck(1, 'French', 'French'),
      deck(2, 'Chinese', 'Mandarin Chinese'),
    ]
    const cards = [card({ id: 1, deckId: 2, word: '朋友', favorite: true, favoritedAt: 100 })]

    const groups = groupFavoritesByLanguage(decks, cards)
    expect(groups.map((g) => g.key)).toEqual(['zh', 'fr'])
    expect(groups[0].cards).toHaveLength(1)
    expect(groups[1].cards).toHaveLength(0)
  })
})

describe('sortFavorites', () => {
  const sample = [
    card({ id: 1, deckId: 1, word: 'kopi', favorite: true, favoritedAt: 200, lookups: 1 }),
    card({ id: 2, deckId: 1, word: 'air', favorite: true, favoritedAt: 500, lookups: 0 }),
    card({ id: 3, deckId: 1, word: 'makan', favorite: true, favoritedAt: 100, lookups: 4 }),
  ]

  it('sorts newest-starred first for recent', () => {
    expect(sortFavorites(sample, 'recent').map((c) => c.word)).toEqual(['air', 'kopi', 'makan'])
  })

  it('sorts alphabetically for word', () => {
    expect(sortFavorites(sample, 'word').map((c) => c.word)).toEqual(['air', 'kopi', 'makan'])
  })

  it('sorts by lookups descending for lookups', () => {
    expect(sortFavorites(sample, 'lookups').map((c) => c.word)).toEqual(['makan', 'kopi', 'air'])
  })
})
