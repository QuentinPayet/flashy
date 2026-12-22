import type { Dictionary } from './dictionary'
import type { Glyph, Point, Quad, ReadLine, ScanLine, ScanWord } from './types'

// Turns the characters found in a picture into lines of tappable words.

const isChinese = (text: string) => /^\p{Script=Han}$/u.test(text) && text.length === 1
const centre = (quad: Quad): Point => ({
  x: quad.reduce((s, p) => s + p.x, 0) / 4,
  y: quad.reduce((s, p) => s + p.y, 0) / 4,
})
const size = (quad: Quad) =>
  Math.max(
    Math.hypot(quad[1].x - quad[0].x, quad[1].y - quad[0].y),
    Math.hypot(quad[3].x - quad[0].x, quad[3].y - quad[0].y),
  )

/** A lone character may belong to a sign written top to bottom, so it has to wait for the others. */
export const isSingle = (line: ReadLine) =>
  line.glyphs.length === 1 && isChinese(line.glyphs[0].text)

/** Returns the line's words, or null when it has no Chinese. */
export function layOut(line: ReadLine, dictionary: Dictionary): ScanLine | null {
  const words: ScanWord[] = []
  let run: Glyph[] = []
  const flush = () => {
    if (!run.length) return
    for (const [from, to] of dictionary.split(run.map((g) => g.text).join(''))) {
      const first = run[from].quad
      const last = run[to - 1].quad
      const text = run
        .slice(from, to)
        .map((g) => g.text)
        .join('')
      const entry = dictionary.lookUp({ text })[0]
      words.push({
        text,
        simplified: entry?.simplified ?? text,
        pinyin: entry?.pinyin ?? '',
        quad: line.stacked
          ? [first[0], first[1], last[2], last[3]]
          : [first[0], last[1], last[2], first[3]],
      })
    }
    run = []
  }
  for (const glyph of line.glyphs) {
    if (isChinese(glyph.text)) run.push(glyph)
    else if (glyph.text.trim()) flush() // spaces don't end a word: signs often space characters out
  }
  flush()
  return words.length ? { text: line.text, words } : null
}

/** Joins lone characters of similar size, stacked closely in one column, into downward lines. */
export function joinColumns(singles: ReadLine[]): ReadLine[] {
  const columns: Glyph[][] = []
  const glyphs = singles
    .map((line) => line.glyphs[0])
    .sort((a, b) => centre(a.quad).y - centre(b.quad).y)
  for (const glyph of glyphs) {
    const column = columns.find((c) => follows(c.at(-1)!.quad, glyph.quad))
    if (column) column.push(glyph)
    else columns.push([glyph])
  }
  return columns.map((column) => ({
    text: column.map((g) => g.text).join(''),
    glyphs: column,
    stacked: true,
  }))
}

function follows(above: Quad, below: Quad) {
  const height = size(above)
  const ratio = size(below) / height
  const gap = centre(below).y - centre(above).y
  return (
    ratio > 0.65 &&
    ratio < 1.5 &&
    Math.abs(centre(below).x - centre(above).x) < height * 0.4 &&
    gap > height * 0.5 &&
    gap < height * 2.2
  )
}

/** 0 when the point is inside the shape, otherwise how far it is from the nearest edge. */
export function distanceTo(quad: Quad, p: Point) {
  let left = true,
    right = true,
    nearest = Infinity
  quad.forEach((a, i) => {
    const b = quad[(i + 1) % 4]
    const dx = b.x - a.x,
      dy = b.y - a.y
    const side = dx * (p.y - a.y) - dy * (p.x - a.x)
    if (side < 0) left = false
    if (side > 0) right = false
    const t = Math.min(
      1,
      Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
    )
    nearest = Math.min(nearest, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy))
  })
  return left || right ? 0 : nearest
}
