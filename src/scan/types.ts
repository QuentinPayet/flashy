/** Shared shapes for the scanner. Quads run clockwise from the top left, in
 *  the frozen picture's own pixels. */

export interface Point {
  x: number
  y: number
}
export type Quad = Point[]

export interface Glyph {
  text: string
  quad: Quad
  confidence?: number
}

export interface ReadLine {
  text: string
  glyphs: Glyph[]
  confidence?: number
  /** Lone characters joined into a column, read top to bottom. */
  stacked?: boolean
}

export interface ScanWord {
  text: string
  /** The dictionary's simplified form — what a card is saved as. */
  simplified: string
  pinyin: string
  quad: Quad
}

export interface ScanLine {
  text: string
  words: ScanWord[]
}

/** A word to look up. `reading` is how it is said inside a larger word. */
export interface Term {
  text: string
  reading?: string
}

export interface Entry {
  simplified: string
  pinyin: string
  meaning: string
}

export interface Pixels {
  data: Uint8ClampedArray
  width: number
  height: number
}

export interface Found {
  entries: Entry[]
  parts: { term: Term; entry?: Entry }[]
}

export type ToWorker =
  | { type: 'retry' }
  | { type: 'stop' }
  | { type: 'read'; number: number; picture: Pixels }
  | { type: 'lookUp'; id: number; term: Term }

export type FromWorker =
  | { type: 'progress'; progress: number }
  | { type: 'ready' }
  | { type: 'unavailable' }
  | { type: 'line'; picture: number; line: ScanLine }
  | { type: 'finished'; picture: number }
  | { type: 'failed'; picture: number }
  | ({ type: 'found'; id: number } & Found)
