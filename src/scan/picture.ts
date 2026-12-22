// The frozen picture: pinch to zoom, drag to move, tap a word to choose it.
import { distanceTo } from './layout'
import type { Point, ScanLine } from './types'

/** How well the reader knows a word, which decides how loudly it is outlined. */
export type Mark = 'new' | 'study' | 'quiet'

export interface Spot {
  line: number
  word: number
}

interface Finger extends Point {
  startX: number
  startY: number
}

const FINGERTIP = 18

export class Picture {
  #canvas: HTMLCanvasElement
  #onTap: (spot: Spot | null) => void
  #image: HTMLCanvasElement | null = null
  #marks: Mark[][] = []
  #ended = new AbortController()
  #lines: ScanLine[] = []
  #chosen: Spot | null = null
  #zoom = 1
  #corner = { x: 0, y: 0 }
  #covered = 0 // height of the panel over the bottom of the picture
  #fingers = new Map<number, Finger>()
  #moved = false
  #slide = 0
  #drawing = 0

  constructor(canvas: HTMLCanvasElement, onTap: (spot: Spot | null) => void) {
    this.#canvas = canvas
    this.#onTap = onTap
    const { signal } = this.#ended
    canvas.addEventListener('pointerdown', (e) => this.#down(e), { signal })
    canvas.addEventListener('pointermove', (e) => this.#move(e), { signal })
    canvas.addEventListener('pointerup', (e) => this.#up(e), { signal })
    canvas.addEventListener('pointercancel', (e) => this.#lift(e), { signal })
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault()
        this.#zoomAt({ x: e.clientX, y: e.clientY }, Math.exp(-e.deltaY / 300))
      },
      { passive: false, signal },
    )
    const resized = new ResizeObserver(() => this.#image && this.#place(this.#corner))
    resized.observe(canvas)
    signal.addEventListener('abort', () => resized.disconnect())
  }

  /** Lets go of the canvas for good. */
  end() {
    this.clear()
    this.#ended.abort()
  }

  show(image: HTMLCanvasElement) {
    this.#image = image
    this.#lines = []
    this.#chosen = null
    this.#zoom = 1
    this.#covered = 0
    this.#place({ x: 0, y: 0 })
  }

  clear() {
    this.#image = null
    cancelAnimationFrame(this.#slide)
  }

  /** `marks` holds one entry per word, in step with `lines`. */
  setLines(lines: ScanLine[], marks: Mark[][]) {
    this.#lines = lines
    this.#marks = marks
    this.#draw()
  }

  /** Highlights a word and slides the picture so that the panel does not hide it. */
  choose(chosen: Spot | null, panelHeight = 0) {
    if (!this.#image) return
    this.#chosen = chosen
    this.#covered = chosen ? panelHeight : 0
    let y = this.#corner.y
    if (chosen) {
      const quad = this.#lines[chosen.line].words[chosen.word].quad
      const bottom = y + Math.max(...quad.map((p) => p.y)) * this.#scale
      y -= Math.max(0, bottom - (this.#canvas.clientHeight - panelHeight - FINGERTIP))
    }
    this.#slideTo(this.#keepInView({ x: this.#corner.x, y }))
  }

  get #size() {
    return this.#image ?? { width: 1, height: 1 }
  }

  get #fit() {
    return Math.min(
      this.#canvas.clientWidth / this.#size.width,
      this.#canvas.clientHeight / this.#size.height,
    )
  }

  get #scale() {
    return this.#fit * this.#zoom
  }

  #keepInView({ x, y }: Point): Point {
    const { clientWidth, clientHeight } = this.#canvas
    const width = this.#size.width * this.#scale
    const height = this.#size.height * this.#scale
    const left = Math.max(0, (clientWidth - width) / 2)
    const top = Math.max(0, (clientHeight - height) / 2)
    return {
      x: Math.min(left, Math.max(Math.min(left, clientWidth - width), x)),
      y: Math.min(top, Math.max(Math.min(top, clientHeight - height) - this.#covered, y)),
    }
  }

  #place(corner: Point) {
    cancelAnimationFrame(this.#slide)
    this.#corner = this.#keepInView(corner)
    this.#draw()
  }

  #slideTo(target: Point) {
    cancelAnimationFrame(this.#slide)
    const from = this.#corner
    const began = performance.now()
    const duration = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 220
    const step = (now: number) => {
      const t = duration ? Math.min(1, Math.max(0, now - began) / duration) : 1
      const eased = 1 - (1 - t) ** 3
      this.#corner = {
        x: from.x + (target.x - from.x) * eased,
        y: from.y + (target.y - from.y) * eased,
      }
      this.#draw()
      if (t < 1) this.#slide = requestAnimationFrame(step)
    }
    this.#slide = requestAnimationFrame(step)
  }

  #zoomAt(point: Point, change: number, pan = { x: 0, y: 0 }) {
    const next = Math.min(8, Math.max(1, this.#zoom * change))
    const ratio = next / this.#zoom
    const x = point.x + pan.x - (point.x - this.#corner.x) * ratio
    const y = point.y + pan.y - (point.y - this.#corner.y) * ratio
    this.#zoom = next
    this.#place({ x, y })
  }

  #down(event: PointerEvent) {
    this.#canvas.setPointerCapture(event.pointerId)
    if (!this.#fingers.size) this.#moved = false
    else this.#moved = true
    this.#fingers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      startX: event.clientX,
      startY: event.clientY,
    })
  }

  #move(event: PointerEvent) {
    const finger = this.#fingers.get(event.pointerId)
    if (!finger || !this.#image) return
    if (
      !this.#moved &&
      Math.hypot(event.clientX - finger.startX, event.clientY - finger.startY) < 8
    )
      return
    this.#moved = true
    const before = this.#grip()
    finger.x = event.clientX
    finger.y = event.clientY
    const after = this.#grip()
    const change = before.spread ? after.spread / before.spread : 1
    this.#zoomAt(before, change, { x: after.x - before.x, y: after.y - before.y })
  }

  /** The middle of the fingers and how far apart they are. */
  #grip() {
    const [a, b = a] = this.#fingers.values()
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, spread: Math.hypot(a.x - b.x, a.y - b.y) }
  }

  #up(event: PointerEvent) {
    const tapped = this.#fingers.has(event.pointerId) && !this.#moved
    this.#lift(event)
    if (!tapped || !this.#image) return
    const at = {
      x: (event.clientX - this.#corner.x) / this.#scale,
      y: (event.clientY - this.#corner.y) / this.#scale,
    }
    let nearest: Spot | null = null
    let best = FINGERTIP / this.#scale
    this.#lines.forEach((line, l) =>
      line.words.forEach((word, w) => {
        const away = distanceTo(word.quad, at)
        if (away < best || (away === 0 && best !== 0)) {
          best = away
          nearest = { line: l, word: w }
        }
      }),
    )
    this.#onTap(nearest)
  }

  #lift(event: PointerEvent) {
    this.#fingers.delete(event.pointerId)
  }

  #draw() {
    if (this.#drawing) return
    this.#drawing = requestAnimationFrame(() => {
      this.#drawing = 0
      if (this.#image) this.#paint()
    })
  }

  #paint() {
    const canvas = this.#canvas
    const image = this.#image!
    const density = Math.min(3, devicePixelRatio)
    const width = Math.round(canvas.clientWidth * density)
    const height = Math.round(canvas.clientHeight * density)
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height })
    const g = canvas.getContext('2d')!
    g.setTransform(density, 0, 0, density, 0, 0)
    g.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight)
    const scale = this.#scale
    const { x, y } = this.#corner
    g.imageSmoothingQuality = 'high'
    g.drawImage(image, x, y, image.width * scale, image.height * scale)
    g.lineJoin = 'round'
    // The same colours the reader picked for words in stories.
    const style = getComputedStyle(canvas)
    const colours = {
      new: style.getPropertyValue('--c-new'),
      study: style.getPropertyValue('--c-study'),
      quiet: '#fff',
    }
    this.#lines.forEach((line, l) =>
      line.words.forEach((word, w) => {
        const chosen = this.#chosen?.line === l && this.#chosen.word === w
        const mark = this.#marks[l]?.[w] ?? 'quiet'
        const colour = chosen ? style.getPropertyValue('--accent') : colours[mark]
        const strength = chosen ? 3.5 : mark === 'quiet' ? 1 : 2.25
        const shape = new Path2D()
        word.quad.forEach((p, i) =>
          shape[i ? 'lineTo' : 'moveTo'](x + p.x * scale, y + p.y * scale),
        )
        shape.closePath()
        if (chosen || mark === 'new') {
          g.globalAlpha = chosen ? 0.45 : 0.16
          g.fillStyle = chosen ? '#ffd54a' : colour
          g.fill(shape)
          g.globalAlpha = 1
        }
        g.strokeStyle = 'rgb(0 0 0 / 45%)'
        g.lineWidth = strength + 2
        g.stroke(shape)
        g.strokeStyle = colour
        g.lineWidth = strength
        g.stroke(shape)
      }),
    )
  }
}
