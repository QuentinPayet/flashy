import { describe, expect, it } from 'vitest'
import type { Deck, SavedStory } from './db'
import { deckToScanInto, storyToRead } from './shortcuts'

const deck = (id: number, language: string) =>
  ({ id, language, name: language, createdAt: 0 }) as Deck
const decks = [deck(1, 'Indonesian'), deck(2, 'Chinese'), deck(3, 'Mandarin Chinese')]
const story = (id: number, deckId: number, more: Partial<SavedStory> = {}) =>
  ({ id, deckId, createdAt: id, title: '', story: '', ...more }) as SavedStory
const novel = (totalChapters: number) => ({ totalChapters }) as SavedStory['novel']
const read = (stories: SavedStory[], lang = 'id') => storyToRead(decks, stories, lang)?.id

describe('storyToRead', () => {
  it('opens the novel touched last, in the right language', () => {
    const stories = [
      story(1, 1, { novel: novel(5), lastOpenedAt: 50 }),
      story(2, 1, { novel: novel(5), lastOpenedAt: 40 }),
      story(3, 2, { novel: novel(5), lastOpenedAt: 90 }),
    ]
    expect(read(stories)).toBe(1)
    expect(read(stories, 'zh')).toBe(3)
  })
  it('prefers a novel to a story opened since', () => {
    expect(read([story(1, 1, { novel: novel(5) }), story(2, 1, { lastOpenedAt: 99 })])).toBe(1)
  })
  it('moves on to the next chapter when the last one is finished', () => {
    const one = story(1, 1, { novel: novel(5), finishedAt: 9, lastOpenedAt: 60 })
    expect(read([one, story(2, 1, { parentId: 1 })])).toBe(2)
    // Nothing written after it yet: its last page offers the next chapter.
    expect(read([one])).toBe(1)
  })
  it('passes over a novel read to its end while another is going', () => {
    const done = story(1, 1, { novel: novel(1), finishedAt: 9, lastOpenedAt: 99 })
    expect(read([done, story(2, 1, { novel: novel(3) })])).toBe(2)
    expect(read([done])).toBe(1)
  })
  it('falls back to other stories, then to nothing', () => {
    expect(read([story(1, 1), story(2, 1)])).toBe(2)
    expect(read([story(1, 2)])).toBeUndefined()
  })
})

describe('deckToScanInto', () => {
  it('takes the deck last read in, else the fullest', () => {
    const cards = [{ deckId: 3 }, { deckId: 3 }, { deckId: 2 }]
    expect(deckToScanInto(decks, [story(1, 2)], cards, 'zh')).toBe(2)
    expect(deckToScanInto(decks, [], cards, 'zh')).toBe(3)
    expect(deckToScanInto([decks[0]], [], cards, 'zh')).toBeUndefined()
  })
})
