import { describe, expect, it } from 'vitest'
import { newCardDefaults, type Card, type Deck } from '../db'
import { markLetters, pickWords, sameSpelling, shuffledLetters, spellable } from './spelling'
import { buildSimpleStoryPrompt, linesOf, pieceAt, piecesOf, toSavedStory } from './story'

const deck = { id: 1, name: 'Anglais', language: 'English', meaningLanguage: 'French', createdAt: 0 } as Deck
const card = (id: number, word: string, over: Partial<Card> = {}) =>
  ({ id, deckId: 1, word, meaning: '', example: '', ...newCardDefaults(), ...over }) as Card

describe('simple stories', () => {
  it('asks for beginner English with French beside every sentence', () => {
    const p = buildSimpleStoryPrompt({ deck, topic: 'at the café', level: 1 })
    expect(p).toContain('300 most common words of English')
    expect(p).toContain('natural French for exactly that sentence')
  })
  it('keeps sentences and translations paired, even when one is missing', () => {
    const saved = toSavedStory(
      { title: 'T', titleTranslation: 'Le T', names: [], words: [],
        sentences: [{ text: 'Hello\n\nTom.', translation: '' }, { text: 'Bye.', translation: 'Au revoir.' }] },
      1, 'x')
    expect(linesOf(saved)).toEqual([
      { text: 'Hello Tom.', translation: '—' }, { text: 'Bye.', translation: 'Au revoir.' }])
  })
  it('refuses an empty story', () => {
    expect(() => toSavedStory({ title: '', titleTranslation: '', names: [], words: [], sentences: [] }, 1, 'x')).toThrow()
  })
  it('follows the voice word by word', () => {
    const pieces = piecesOf('He is here.')
    expect(pieces[pieceAt(pieces, 3)].text).toBe('is')
  })
})

describe('spelling', () => {
  it('takes single words only', () => {
    expect(['house', "don't", 'look for', 'a', '42'].map(spellable)).toEqual([true, true, false, false, false])
  })
  it('offers due words first and leaves out known ones', () => {
    const now = 1000
    const picked = pickWords([card(1, 'new'), card(2, 'due', { state: 'review', due: 5 }), card(3, 'known', { known: true })], now)
    expect(picked.map((c) => c.word)).toEqual(['due', 'new'])
  })
  it('never hands over the letters in order', () => {
    for (let i = 0; i < 50; i++) expect(shuffledLetters('cat').join('')).not.toBe('cat')
    expect(shuffledLetters('cat', () => 0.999).join('')).not.toBe('cat')
  })
  it('forgives capitals and curly apostrophes, not letters', () => {
    expect(sameSpelling(' Don’t ', "don't")).toBe(true)
    expect(sameSpelling('hous', 'house')).toBe(false)
  })
  it('marks only the letter that was missed', () => {
    expect(markLetters('frend', 'friend').filter((m) => !m.ok).map((m) => m.ch)).toEqual(['i'])
    expect(markLetters('hause', 'house').filter((m) => !m.ok).map((m) => m.ch)).toEqual(['o'])
  })
})
