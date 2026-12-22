/** The options that appear when the app's icon is held down (listed in the
 *  manifest, vite.config.ts). Their links can't name a deck or a story, since
 *  those differ on every device, so each is worked out here when it's opened. */

import type { Card, Deck, SavedStory } from './db'
import { langCodeFor } from './speech'

const touched = (s: SavedStory) => s.lastOpenedAt ?? s.createdAt
const latest = (stories: SavedStory[]) =>
  stories.reduce<SavedStory | undefined>(
    (a, b) => (a && touched(a) >= touched(b) ? a : b),
    undefined,
  )

/** Decks in one language, by speech code ('zh', 'id'). */
export function decksIn(decks: Deck[], lang: string): Deck[] {
  return decks.filter((d) => langCodeFor(d.language) === lang)
}

/** The deck to scan into: the one last read in, else the fullest. */
export function deckToScanInto(
  decks: Deck[],
  stories: SavedStory[],
  cards: Pick<Card, 'deckId'>[],
  lang: string,
): number | undefined {
  const mine = decksIn(decks, lang)
  const story = latest(stories.filter((s) => mine.some((d) => d.id === s.deckId)))
  if (story) return story.deckId
  const size = (d: Deck) => cards.filter((c) => c.deckId === d.id).length
  return [...mine].sort((a, b) => size(b) - size(a))[0]?.id
}

/** Where to pick reading back up. The novel touched last, at the chapter
 *  touched last — or the one after it, when that chapter is finished. Novels
 *  read to their end give way to ones still going, and a language with no
 *  novels falls back to its other stories. */
export function storyToRead(
  decks: Deck[],
  stories: SavedStory[],
  lang: string,
): SavedStory | undefined {
  const ids = new Set(decksIn(decks, lang).map((d) => d.id))
  const threads = new Map<number, SavedStory[]>()
  for (const s of stories) {
    if (!ids.has(s.deckId)) continue
    const root = s.parentId ?? s.id
    threads.set(root, [...(threads.get(root) ?? []), s])
  }
  const all = [...threads.values()].map((parts) => parts.sort((a, b) => a.createdAt - b.createdAt))
  const novelOf = (parts: SavedStory[]) => parts.find((s) => s.novel)?.novel
  const over = (parts: SavedStory[]) =>
    parts.every((s) => s.finishedAt) && parts.length >= (novelOf(parts)?.totalChapters ?? 1)

  const novels = all.filter(novelOf)
  const groups = [novels.filter((t) => !over(t)), all.filter((t) => !over(t)), novels, all]
  const pool = groups.find((g) => g.length > 0)
  if (!pool) return undefined

  const last = latest(pool.flat())!
  if (!last.finishedAt) return last
  const parts = pool.find((t) => t.includes(last))!
  return parts.slice(parts.indexOf(last) + 1).find((s) => !s.finishedAt) ?? last
}
