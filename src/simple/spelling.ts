/** The spelling exercise: which words, and what is right or wrong. */

import { inRotation, type Card } from '../db'

export const ROUND = 6

/** Words that can be built from letter tiles. Whole expressions ("look for")
 *  are heard and read, not spelled. */
export function spellable(word: string): boolean {
  return /^[a-z]+(?:['’-][a-z]+)*$/i.test(word.trim()) && word.trim().length > 1
}

/** Words due for practice first, then new ones, then those seen longest ago. */
export function pickWords(cards: Card[], now = Date.now(), n = ROUND): Card[] {
  const rank = (c: Card) => (c.state !== 'new' && c.due <= now ? 0 : c.state === 'new' ? 1 : 2)
  return cards
    .filter((c) => inRotation(c) && spellable(c.word))
    .sort((a, b) => rank(a) - rank(b) || a.due - b.due)
    .slice(0, n)
}

export const isLetter = (ch: string) => /[a-z]/i.test(ch)

/** Tiles for a word, never handed over already in order. */
export function shuffledLetters(word: string, random = Math.random): string[] {
  const letters = [...word.toLowerCase()].filter(isLetter)
  if (new Set(letters).size < 2) return letters
  const out = [...letters]
  for (let tries = 0; tries < 10; tries++) {
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1))
      ;[out[i], out[j]] = [out[j], out[i]]
    }
    if (out.join('') !== letters.join('')) return out
  }
  return [...out.slice(1), out[0]]
}

const plain = (s: string) => s.toLowerCase().replace(/’/g, "'").replace(/\s+/g, '').trim()

export function sameSpelling(typed: string, word: string): boolean {
  return plain(typed) === plain(word)
}

/** The right spelling, each letter marked as written or missed, so the eye goes
 *  to the letter that was wrong. Longest common subsequence: one forgotten
 *  letter must not turn everything after it red. */
export function markLetters(typed: string, word: string): { ch: string; ok: boolean }[] {
  const a = [...plain(typed)]
  const b = [...plain(word)]
  const len = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      len[i][j] = a[i] === b[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1])
  const out: { ch: string; ok: boolean }[] = []
  let i = 0
  let j = 0
  while (j < b.length) {
    if (i < a.length && a[i] === b[j]) {
      out.push({ ch: b[j++], ok: true })
      i++
    } else if (i < a.length && len[i + 1][j] >= len[i][j + 1]) i++
    else out.push({ ch: b[j++], ok: false })
  }
  return out
}
