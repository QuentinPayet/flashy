import type { Glyph, Pixels, Point, Quad, ReadLine } from './types'

// Finds and reads text in a picture, using Baidu's free PP-OCR models. Runs entirely on the device.
//
// 1. The "finder" model marks which pixels belong to text; each blob becomes a tilted rectangle.
// 2. Each rectangle is straightened and handed to the "reader" model, which returns the characters
//    and roughly where along the line it saw each one.

const FINDER_MEAN = [0.485, 0.456, 0.406]
const FINDER_STD = [0.229, 0.224, 0.225]
const LINE_HEIGHT = 48 // the height the reader model expects

export interface ReaderOptions {
  pixelThreshold: number
  boxThreshold: number
  growth: number
  longSide: number
}
interface Tensor {
  data: Float32Array
  dims: number[]
}
export interface Model {
  inputNames: string[]
  outputNames: string[]
  run(inputs: Record<string, unknown>): Promise<Record<string, Tensor>>
}
export interface Engine {
  Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => unknown
}
interface Rect {
  area: number
  ux: number
  uy: number
  minU: number
  maxU: number
  minV: number
  maxV: number
  width: number
  height: number
}
interface Decoded {
  text: string
  confidence: number
  from: number
  to: number
}

export class Reader {
  private ort: Engine
  private finder: Model
  private reader: Model
  private characters: string[]
  private options: ReaderOptions

  constructor(
    ort: Engine,
    finder: Model,
    reader: Model,
    characters: string[],
    options: ReaderOptions,
  ) {
    this.ort = ort
    this.finder = finder
    this.reader = reader
    this.characters = characters
    this.options = options
  }

  /** Yields one line at a time, so results can be shown as they arrive. */
  async *read(picture: Pixels, stopped: () => boolean = () => false): AsyncGenerator<ReadLine> {
    const boxes = await this.findLines(picture)
    for (const box of boxes) {
      if (stopped()) return
      const line = await this.readLine(picture, box)
      if (line) yield line
    }
  }

  private async findLines(picture: Pixels): Promise<Quad[]> {
    const { longSide, pixelThreshold, boxThreshold, growth } = this.options
    const scale = Math.min(1, longSide / Math.max(picture.width, picture.height))
    const width = Math.max(32, Math.round((picture.width * scale) / 32) * 32)
    const height = Math.max(32, Math.round((picture.height * scale) / 32) * 32)
    const input = toFinderInput(picture, width, height)
    const output = await this.run(this.finder, input, [1, 3, height, width])
    const toPicture = (p: Point) => ({
      x: (p.x * picture.width) / width,
      y: (p.y * picture.height) / height,
    })
    return blobs(output.data, width, height, pixelThreshold)
      .map((blob) => smallestRectangle(blob.edge))
      .filter(
        (rect) =>
          Math.min(rect.width, rect.height) >= 3 &&
          averageInside(rect, output.data, width, height) >= boxThreshold,
      )
      .map((rect) => upright(grow(rect, growth).map(toPicture)))
      .sort((a, b) => a[0].y - b[0].y)
  }

  private async readLine(picture: Pixels, quad: Quad): Promise<ReadLine | null> {
    const wide = distance(quad[0], quad[1])
    const tall = distance(quad[0], quad[3])
    if (wide < 4 || tall < 4) return null
    const downward = tall > wide * 1.5
    // A downward line is turned on its side: its top becomes the left end.
    const straight = downward ? [quad[1], quad[2], quad[3], quad[0]] : quad
    const length = downward ? tall : wide
    const thickness = downward ? wide : tall
    const width = Math.min(3200, Math.max(16, Math.round((LINE_HEIGHT * length) / thickness)))
    const output = await this.run(this.reader, toReaderInput(picture, straight, width), [
      1,
      3,
      LINE_HEIGHT,
      width,
    ])
    const [, steps, classes] = output.dims
    const found = decode(output.data, steps, classes, this.characters)
    if (!found.length) return null
    return {
      text: found.map((c) => c.text).join(''),
      confidence: found.reduce((sum, c) => sum + c.confidence, 0) / found.length,
      glyphs: placeCharacters(found, straight, length / thickness),
    }
  }

  private async run(model: Model, data: Float32Array, shape: number[]): Promise<Tensor> {
    const tensor = new this.ort.Tensor('float32', data, shape)
    const results = await model.run({ [model.inputNames[0]]: tensor })
    return results[model.outputNames[0]]
  }
}

/** Shrinks by averaging, which keeps thin strokes that plain sampling would drop. */
function toFinderInput({ data, width: w, height: h }: Pixels, width: number, height: number) {
  const out = new Float32Array(3 * width * height)
  const plane = width * height
  for (let y = 0; y < height; y++) {
    const top = Math.floor((y * h) / height)
    const bottom = Math.max(top + 1, Math.floor(((y + 1) * h) / height))
    for (let x = 0; x < width; x++) {
      const left = Math.floor((x * w) / width)
      const right = Math.max(left + 1, Math.floor(((x + 1) * w) / width))
      let r = 0,
        g = 0,
        b = 0
      for (let sy = top; sy < bottom; sy++) {
        for (let sx = left, i = (sy * w + left) * 4; sx < right; sx++, i += 4) {
          r += data[i]
          g += data[i + 1]
          b += data[i + 2]
        }
      }
      const n = (bottom - top) * (right - left) * 255
      const at = y * width + x
      out[at] = (b / n - FINDER_MEAN[0]) / FINDER_STD[0]
      out[at + plane] = (g / n - FINDER_MEAN[1]) / FINDER_STD[1]
      out[at + 2 * plane] = (r / n - FINDER_MEAN[2]) / FINDER_STD[2]
    }
  }
  return out
}

/** Cuts a tilted line out of the picture and straightens it, averaging samples when shrinking. */
function toReaderInput({ data, width: w, height: h }: Pixels, quad: Quad, width: number) {
  const out = new Float32Array(3 * width * LINE_HEIGHT)
  const plane = width * LINE_HEIGHT
  const shrink = distance(quad[0], quad[3]) / LINE_HEIGHT
  const n = Math.min(4, Math.max(1, Math.round(shrink)))
  for (let y = 0; y < LINE_HEIGHT; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0,
        g = 0,
        b = 0
      for (let sy = 0; sy < n; sy++) {
        for (let sx = 0; sx < n; sx++) {
          const p = within(quad, (x + (sx + 0.5) / n) / width, (y + (sy + 0.5) / n) / LINE_HEIGHT)
          const px = Math.min(w - 1.001, Math.max(0, p.x - 0.5))
          const py = Math.min(h - 1.001, Math.max(0, p.y - 0.5))
          const x0 = px | 0,
            y0 = py | 0
          const fx = px - x0,
            fy = py - y0
          const i = (y0 * w + x0) * 4,
            j = i + w * 4
          const a = (1 - fx) * (1 - fy),
            c = fx * (1 - fy),
            d = (1 - fx) * fy,
            e = fx * fy
          r += data[i] * a + data[i + 4] * c + data[j] * d + data[j + 4] * e
          g += data[i + 1] * a + data[i + 5] * c + data[j + 1] * d + data[j + 5] * e
          b += data[i + 2] * a + data[i + 6] * c + data[j + 2] * d + data[j + 6] * e
        }
      }
      const at = y * width + x,
        scale = 1 / (127.5 * n * n)
      out[at] = b * scale - 1
      out[at + plane] = g * scale - 1
      out[at + 2 * plane] = r * scale - 1
    }
  }
  return out
}

/** The model gives its best guess per thin slice; repeats are merged and class 0 means "nothing". */
function decode(scores: Float32Array, steps: number, classes: number, characters: string[]) {
  const found: Decoded[] = []
  let previous = 0
  for (let t = 0; t < steps; t++) {
    let best = 0
    const row = t * classes
    for (let c = 1; c < classes; c++) if (scores[row + c] > scores[row + best]) best = c
    if (best !== 0) {
      if (best !== previous)
        found.push({
          text: characters[best - 1] ?? ' ',
          confidence: scores[row + best],
          from: t / steps,
          to: (t + 1) / steps,
        })
      else found.at(-1)!.to = (t + 1) / steps
    }
    previous = best
  }
  return found
}

/** Gives each character a box: centred where it was seen, as wide as it is tall, never overlapping. */
function placeCharacters(found: Decoded[], quad: Quad, ratio: number): Glyph[] {
  const middle = found.map((c) => (c.from + c.to) / 2)
  const half = 0.48 / ratio
  return found.map((c, i) => {
    const left = Math.max(0, middle[i] - half, i ? (middle[i - 1] + middle[i]) / 2 : 0)
    const right = Math.min(
      1,
      middle[i] + half,
      i < found.length - 1 ? (middle[i] + middle[i + 1]) / 2 : 1,
    )
    return {
      text: c.text,
      confidence: c.confidence,
      quad: [
        within(quad, left, 0),
        within(quad, right, 0),
        within(quad, right, 1),
        within(quad, left, 1),
      ],
    }
  })
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

/** The point a fraction u along and v down a four-cornered shape. */
function within([a, b, c, d]: Quad, u: number, v: number): Point {
  return {
    x: (a.x * (1 - u) + b.x * u) * (1 - v) + (d.x * (1 - u) + c.x * u) * v,
    y: (a.y * (1 - u) + b.y * u) * (1 - v) + (d.y * (1 - u) + c.y * u) * v,
  }
}

/** Connected groups of text pixels, each reduced to its outermost pixels per row. */
function blobs(scores: Float32Array, width: number, height: number, threshold: number) {
  const seen = new Uint8Array(width * height)
  const stack: number[] = []
  const found: { edge: Point[] }[] = []
  for (let start = 0; start < seen.length; start++) {
    if (seen[start] || scores[start] <= threshold) continue
    seen[start] = 1
    stack.push(start)
    const rows = new Map<number, [number, number]>()
    while (stack.length) {
      const at = stack.pop()!
      const x = at % width,
        y = (at - x) / width
      const row = rows.get(y)
      if (!row) rows.set(y, [x, x])
      else if (x < row[0]) row[0] = x
      else if (x > row[1]) row[1] = x
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx,
            ny = y + dy,
            next = ny * width + nx
          if (
            nx < 0 ||
            ny < 0 ||
            nx >= width ||
            ny >= height ||
            seen[next] ||
            scores[next] <= threshold
          )
            continue
          seen[next] = 1
          stack.push(next)
        }
      }
    }
    const edge: Point[] = []
    for (const [y, [from, to]] of rows) {
      edge.push({ x: from, y }, { x: to + 1, y }, { x: from, y: y + 1 }, { x: to + 1, y: y + 1 })
    }
    found.push({ edge })
  }
  return found
}

function hull(points: Point[]) {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y)
  const half = (list: Point[]) => {
    const out: Point[] = []
    for (const p of list) {
      while (out.length > 1) {
        const a = out.at(-2)!,
          b = out.at(-1)!
        if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) > 0) break
        out.pop()
      }
      out.push(p)
    }
    out.pop()
    return out
  }
  return [...half(sorted), ...half(sorted.reverse())]
}

/** The tightest rectangle, at any tilt, around a set of points. */
function smallestRectangle(points: Point[]): Rect {
  const outline = hull(points)
  let best: Rect | null = null
  for (const [i, a] of outline.entries()) {
    const b = outline[(i + 1) % outline.length]
    const length = distance(a, b)
    const ux = (b.x - a.x) / length,
      uy = (b.y - a.y) / length
    let minU = Infinity,
      maxU = -Infinity,
      minV = Infinity,
      maxV = -Infinity
    for (const p of outline) {
      const u = p.x * ux + p.y * uy,
        v = p.y * ux - p.x * uy
      minU = Math.min(minU, u)
      maxU = Math.max(maxU, u)
      minV = Math.min(minV, v)
      maxV = Math.max(maxV, v)
    }
    const area = (maxU - minU) * (maxV - minV)
    if (!best || area < best.area)
      best = { area, ux, uy, minU, maxU, minV, maxV, width: maxU - minU, height: maxV - minV }
  }
  return best!
}

function cornersOf({ ux, uy, minU, maxU, minV, maxV }: Rect): Quad {
  return [
    [minU, minV],
    [maxU, minV],
    [maxU, maxV],
    [minU, maxV],
  ].map(([u, v]) => ({ x: u * ux - v * uy, y: u * uy + v * ux }))
}

/** The finder marks only the core of each line, so the rectangle is grown to cover whole characters. */
function grow(rect: Rect, growth: number) {
  const by = (rect.area * growth) / (2 * (rect.width + rect.height))
  return cornersOf({
    ...rect,
    minU: rect.minU - by,
    maxU: rect.maxU + by,
    minV: rect.minV - by,
    maxV: rect.maxV + by,
  })
}

function averageInside(rect: Rect, scores: Float32Array, width: number, height: number) {
  const quad = cornersOf(rect)
  const across = Math.min(60, Math.ceil(rect.width)),
    down = Math.min(60, Math.ceil(rect.height))
  let sum = 0
  for (let j = 0; j < down; j++) {
    for (let i = 0; i < across; i++) {
      const p = within(quad, (i + 0.5) / across, (j + 0.5) / down)
      const x = Math.min(width - 1, Math.max(0, p.x | 0)),
        y = Math.min(height - 1, Math.max(0, p.y | 0))
      sum += scores[y * width + x]
    }
  }
  return sum / (across * down)
}

/** Orders corners clockwise from the top left. */
function upright(corners: Quad): Quad {
  const byX = [...corners].sort((a, b) => a.x - b.x)
  const [topLeft, bottomLeft] = byX.slice(0, 2).sort((a, b) => a.y - b.y)
  const [topRight, bottomRight] = byX.slice(2).sort((a, b) => a.y - b.y)
  return [topLeft, topRight, bottomRight, bottomLeft]
}
