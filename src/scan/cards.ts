/** Turning a scanned word into a card, and back: which words on a picture the
 *  deck already knows. */

import { db, favoritePatch, newCardDefaults, statusPatch, type Card, type WordStatus } from '../db'
import { defKey } from '../text'
import type { Mark } from './picture'
import type { Entry } from './types'

const SENSES_KEPT = 3

/** The dictionary lists every sense a word ever had, with measure words and
 *  bracketed usage notes. A card wants the first few, plainly. */
export function cardMeaning(meaning: string): string {
  const senses = meaning
    .split('; ')
    .filter((sense) => !/^(CL:|variant of|old variant of)/.test(sense))
    .map((sense) =>
      sense
        .replace(/\([^)]*\)/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean)
  return [...new Set(senses)].slice(0, SENSES_KEPT).join('; ') || meaning
}

export function cardsByWord(cards: Card[]): Map<string, Card> {
  return new Map(cards.map((c) => [defKey(c.word), c]))
}

/** The card for a word, whichever script the sign or the card is written in. */
export function cardFor(
  cards: Map<string, Card>,
  word: { text: string; simplified?: string },
): Card | undefined {
  return (
    cards.get(defKey(word.text)) ??
    (word.simplified ? cards.get(defKey(word.simplified)) : undefined)
  )
}

export function markOf(card: Card | undefined): Mark {
  if (!card) return 'new'
  return card.known || card.ignored ? 'quiet' : 'study'
}

/** Add a scanned word to the deck. The line it was read from is kept as its
 *  example; the picture never is. A second tap before the deck has caught up
 *  finds the first one's card instead of adding another. */
export async function addScannedWord(
  deckId: number,
  entry: Entry,
  line: string,
  status: WordStatus,
  favorite = false,
): Promise<void> {
  const word = entry.simplified
  await db.transaction('rw', db.cards, async () => {
    const existing = await db.cards
      .where({ deckId })
      .filter((c) => defKey(c.word) === defKey(word))
      .first()
    if (existing) return
    await db.cards.add({
      deckId,
      word,
      meaning: cardMeaning(entry.meaning),
      example: line.trim() === word ? '' : line.trim(),
      roman: entry.pinyin || undefined,
      ...newCardDefaults(),
      ...statusPatch(status),
      ...(favorite ? favoritePatch(true) : {}),
    })
  })
}
