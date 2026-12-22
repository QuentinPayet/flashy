import type { Entry, Term } from './types'

// The offline dictionary: looks words up and splits running text into words.

const TOTAL_WORDS = 60_000_000
const RARE_WORD = 3
const UNKNOWN_CHARACTER = 0.5

export class Dictionary {
  #text: string
  #index = new Map<string, { lines: number[]; frequency: number }>() // word -> { lines: where its entries start, frequency }
  #longest = 1

  /** text: one entry per line, tab separated: simplified, traditional, pinyin, meaning, frequency. */
  constructor(text: string) {
    this.#text = text
    for (let start = 0; start < text.length;) {
      let end = text.indexOf('\n', start)
      if (end < 0) end = text.length
      const first = text.indexOf('\t', start)
      const second = text.indexOf('\t', first + 1)
      const simplified = text.slice(start, first)
      const traditional = text.slice(first + 1, second)
      const frequency = Number(text.slice(text.lastIndexOf('\t', end) + 1, end))
      this.#add(simplified, start, frequency)
      if (traditional !== simplified) this.#add(traditional, start, frequency)
      this.#longest = Math.max(this.#longest, simplified.length)
      start = end + 1
    }
  }

  #add(word: string, line: number, frequency: number) {
    const slot = this.#index.get(word)
    if (!slot) {
      this.#index.set(word, { lines: [line], frequency })
    } else {
      slot.lines.push(line)
      slot.frequency = Math.max(slot.frequency, frequency)
    }
  }

  /**
   * Entries for a word in simplified or traditional characters, most useful first. When the reading
   * inside a larger word is known, it wins: 行 in 银行 is háng, not xíng.
   */
  lookUp({ text, reading }: Term): Entry[] {
    const entries = (this.#index.get(text)?.lines ?? []).map((start) => {
      const end = this.#text.indexOf('\n', start)
      const [simplified, , pinyin, meaning] = this.#text
        .slice(start, end < 0 ? undefined : end)
        .split('\t')
      return { simplified, pinyin, meaning }
    })
    if (!reading) return entries
    const isName = (e: Entry) => isCapital(e.pinyin) && !isCapital(reading)
    const rank = (e: Entry) =>
      e.pinyin.toLowerCase() !== reading.toLowerCase() ? 2 : isName(e) ? 1 : 0
    return entries.sort((a, b) => rank(a) - rank(b))
  }

  /** Splits Chinese characters into words, choosing the most likely combination. */
  split(text: string, allowWhole = true): [number, number][] {
    const n = text.length
    const best = new Array<number>(n + 1).fill(-Infinity)
    const cameFrom = new Array<number>(n + 1).fill(0)
    best[0] = 0
    for (let start = 0; start < n; start++) {
      for (let end = start + 1; end <= Math.min(n, start + this.#longest); end++) {
        if (!allowWhole && end - start === n) continue
        const slot = this.#index.get(text.slice(start, end))
        if (!slot && end - start > 1) continue
        const weight = slot ? Math.max(slot.frequency, RARE_WORD) : UNKNOWN_CHARACTER
        const score = best[start] + Math.log(weight / TOTAL_WORDS)
        if (score > best[end]) {
          best[end] = score
          cameFrom[end] = start
        }
      }
    }
    const spans: [number, number][] = []
    for (let end = n; end > 0; end = cameFrom[end]) spans.unshift([cameFrom[end], end])
    return spans
  }

  /** The smaller words or characters a word is made of, pronounced as they are in that word. */
  partsOf(term: Term): Term[] {
    const { text } = term
    if (text.length < 2) return []
    // One syllable per character, except in a few entries with letters or punctuation.
    const syllables = this.lookUp(term)[0]?.pinyin.split(' ')
    const matched = syllables?.length === text.length
    return this.split(text, false).map(([from, to]) => ({
      text: text.slice(from, to),
      reading: matched ? syllables!.slice(from, to).join(' ') : undefined,
    }))
  }
}

const isCapital = (text: string) => text[0] !== text[0].toLowerCase()
