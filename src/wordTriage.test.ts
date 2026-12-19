import { describe, expect, it } from 'vitest'
import {
  TRIAGE_DEAD_ZONE,
  TRIAGE_RADIUS,
  computeTriageLayout,
  hitTestTriage,
  type TriageAction,
} from './wordTriage'

describe('wordTriage geometry & hit-testing', () => {
  it('places bubbles in an upper arc in the middle of the viewport', () => {
    const layout = computeTriageLayout(200, 400, 400, 800)
    expect(layout.flipped).toBe(false)
    expect(layout.hubX).toBe(200)
    expect(layout.hubY).toBe(400)
    // Every bubble is above the hub (y < hubY)
    for (const b of layout.bubbles) {
      expect(b.y).toBeLessThan(layout.hubY)
    }
    // Meaning pill sits above all bubbles
    expect(layout.pillY).toBeLessThan(Math.min(...layout.bubbles.map((b) => b.y)))
  })

  it('flips the arc downward when the word is near the top edge', () => {
    const layout = computeTriageLayout(200, 90, 400, 800)
    expect(layout.flipped).toBe(true)
    for (const b of layout.bubbles) {
      expect(b.y).toBeGreaterThan(layout.hubY)
    }
    // Left-to-right ordering stays consistent when flipped
    const xs = layout.bubbles.map((b) => b.x)
    expect(xs[0]).toBeLessThan(xs[1])
    expect(xs[1]).toBeLessThan(xs[2])
    expect(xs[2]).toBeLessThan(xs[3])
  })

  it('clamps hubX near left and right viewport edges so bubbles stay on-screen', () => {
    const left = computeTriageLayout(12, 400, 390, 844)
    for (const b of left.bubbles) {
      expect(b.x).toBeGreaterThanOrEqual(24)
    }
    const right = computeTriageLayout(380, 400, 390, 844)
    for (const b of right.bubbles) {
      expect(b.x).toBeLessThanOrEqual(390 - 24)
    }
  })

  it('returns null inside the center dead zone', () => {
    const layout = computeTriageLayout(200, 400, 400, 800)
    expect(hitTestTriage(200, 400, layout)).toBeNull()
    expect(hitTestTriage(200 + TRIAGE_DEAD_ZONE - 2, 400, layout)).toBeNull()
  })

  it('selects each bubble reliably by directional flick even past the ring', () => {
    const layout = computeTriageLayout(200, 400, 400, 800)
    for (const b of layout.bubbles) {
      // Exact bubble center
      expect(hitTestTriage(b.x, b.y, layout)).toBe(b.action)
      // Far flick along the same ray (1.8x radius)
      const farX = layout.hubX + b.dx * 1.8
      const farY = layout.hubY + b.dy * 1.8
      expect(hitTestTriage(farX, farY, layout)).toBe(b.action)
    }
  })

  it('cancels when dragging downward away from an upper arc', () => {
    const layout = computeTriageLayout(200, 400, 400, 800)
    expect(hitTestTriage(200, 400 + TRIAGE_RADIUS, layout)).toBeNull()
  })

  it('respects disabled actions', () => {
    const layout = computeTriageLayout(200, 400, 400, 800)
    const known = layout.bubbles.find((b) => b.action === 'known')!
    expect(hitTestTriage(known.x, known.y, layout, new Set<TriageAction>(['known']))).toBeNull()
  })
})
