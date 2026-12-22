/** Short, one-sentence-at-a-time stories for simple mode. One call returns the
 *  sentences already paired with their translation, so the screen can always
 *  show and say exactly the French for the English in front of the reader. */

import { callGeminiJson } from '../ai'
import type { Deck, SavedStory } from '../db'
import { meaningLanguageOf } from '../meaningLanguage'
import { defKey, tokenizeWords } from '../text'

export type SimpleLevel = 1 | 2 | 3

const LEVELS: Record<SimpleLevel, { sentences: number; rules: string }> = {
  1: {
    sentences: 8,
    rules: `ABSOLUTE BEGINNER. Only the 300 most common words of English, plus the few objects the situation needs. Present tense only. 3 to 6 words per sentence. One idea per sentence. Repeat the useful words several times across the story.`,
  },
  2: {
    sentences: 10,
    rules: `BEGINNER. The 700 most common words of English. Present tense and the commonest past forms. 5 to 9 words per sentence, at most one "and", "but" or "because" in a sentence. Repeat the useful words.`,
  },
  3: {
    sentences: 14,
    rules: `ELEMENTARY. The 1,500 most common words of English. Present, past and "going to". 6 to 13 words per sentence, with common phrasal verbs.`,
  },
}

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    titleTranslation: { type: 'STRING' },
    sentences: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { text: { type: 'STRING' }, translation: { type: 'STRING' } },
        required: ['text', 'translation'],
      },
    },
    names: { type: 'ARRAY', items: { type: 'STRING' } },
    words: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          word: { type: 'STRING' },
          meaning: { type: 'STRING' },
          emoji: { type: 'STRING' },
          useful: { type: 'BOOLEAN' },
        },
        required: ['word', 'meaning', 'useful'],
      },
    },
  },
  required: ['title', 'titleTranslation', 'sentences', 'names', 'words'],
}

export function buildSimpleStoryPrompt(opts: {
  deck: Deck
  topic: string
  level: SimpleLevel
  learning?: string[]
  avoidTitles?: string[]
}): string {
  const { deck, topic, level, learning = [], avoidTitles = [] } = opts
  const native = meaningLanguageOf(deck)
  const { sentences, rules } = LEVELS[level]
  return [
    `Write a very short, warm story in ${deck.language} for an adult who speaks ${native} and is learning ${deck.language}. They read with difficulty: the story is read aloud to them, one sentence on screen at a time.`,
    `Situation: "${topic}". Everyday adult life, a small human moment, a clear ending. Never childish.`,
    `Exactly ${sentences} sentences, in "sentences", each with "text" (${deck.language}) and "translation" (simple, natural ${native} for exactly that sentence).`,
    `LEVEL — ${rules}`,
    `Natural spoken ${deck.language} with ordinary contractions. Each sentence must make sense when heard alone. At most two named people. No headings, no speaker labels, no lists.`,
    learning.length > 0
      ? `The reader is learning these words. Use a few where they fit naturally: ${learning.join(', ')}.`
      : '',
    avoidTitles.length > 0 ? `Already read: ${avoidTitles.join('; ')}. Tell something different.` : '',
    `"title": 2 to 5 words in ${deck.language}. "titleTranslation": the same in ${native}.`,
    `"names": the personal names used.`,
    `"words": EVERY distinct word of the story except names, one entry per word as separated by spaces, spelled exactly as in the text, contractions as one entry. "meaning": 1 to 4 ${native} words for the sense it has here; if it is part of a phrasal verb or expression, the meaning of the whole, followed by the expression in brackets. "emoji": one emoji, only if it pictures the word plainly. "useful": true for the 6 to 8 concrete, common words most worth learning to spell.`,
  ]
    .filter(Boolean)
    .join('\n')
}

interface RawStory {
  title: string
  titleTranslation: string
  sentences: { text: string; translation: string }[]
  names: string[]
  words: { word: string; meaning: string; emoji?: string; useful: boolean }[]
}

/** One paragraph per sentence, on both sides, is what keeps them paired. */
export function toSavedStory(raw: RawStory, deckId: number, topic: string): Omit<SavedStory, 'id'> {
  const oneLine = (s: string) => (s ?? '').replace(/\s+/g, ' ').trim()
  const pairs = (raw.sentences ?? [])
    .map((s) => ({ text: oneLine(s.text), translation: oneLine(s.translation) }))
    .filter((s) => s.text)
  if (pairs.length === 0) throw new Error('empty story')
  return {
    deckId,
    title: oneLine(raw.title) || pairs[0].text,
    summary: oneLine(raw.titleTranslation),
    story: pairs.map((p) => p.text).join('\n\n'),
    translation: pairs.map((p) => p.translation || '—').join('\n\n'),
    glossary: (raw.words ?? [])
      .filter((w) => w.word?.trim() && w.meaning?.trim())
      .map((w) => ({
        word: w.word.trim(),
        meaning: w.meaning.trim(),
        emoji: w.emoji?.trim() || undefined,
        isNew: !!w.useful,
      })),
    characterNames: raw.names ?? [],
    kind: 'paste',
    simple: true,
    topic,
    createdAt: Date.now(),
  }
}

export async function writeSimpleStory(
  opts: Parameters<typeof buildSimpleStoryPrompt>[0],
): Promise<Omit<SavedStory, 'id'>> {
  const raw = await callGeminiJson<RawStory>(buildSimpleStoryPrompt(opts), SCHEMA, {
    tier: 'story',
    label: 'simple-story',
    budgetMs: 90_000,
    tries: 2,
  })
  return toSavedStory(raw, opts.deck.id, opts.topic)
}

export interface Line {
  text: string
  translation: string
}

export function linesOf(story: Pick<SavedStory, 'story' | 'translation'>): Line[] {
  const fr = (story.translation ?? '').split('\n\n')
  return story.story.split('\n\n').map((text, i) => ({ text, translation: fr[i] ?? '' }))
}

export interface Piece {
  text: string
  /** Where it starts in the sentence, to follow the voice. */
  start: number
  word: boolean
}

export function piecesOf(text: string): Piece[] {
  let start = 0
  return tokenizeWords(text, 'en').map((t) => {
    const p = { text: t, start, word: /\p{L}/u.test(t) }
    start += t.length
    return p
  })
}

/** Which piece the voice is on, given how far into the sentence it is. */
export function pieceAt(pieces: Piece[], char: number): number {
  let at = -1
  pieces.forEach((p, i) => {
    if (p.word && p.start <= char) at = i
  })
  return at
}

export { defKey }
