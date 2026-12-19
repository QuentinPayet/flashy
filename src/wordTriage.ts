/** Pure geometry and pie-sector hit-testing for press-and-drag word triage
 *  bubbles in the story reader. Kept pure and DOM-free so layout clamping,
 *  top-edge flipping, and directional flick selection can be unit-tested. */

export type TriageAction = 'ignored' | 'inStudy' | 'known' | 'favorite'

export interface TriageBubbleDef {
  action: TriageAction
  label: string
  /** Math angle in degrees (0 = right, 90 = up, 180 = left). Mirrored
   *  vertically when the arc flips downward near the top of the viewport. */
  angleDeg: number
}

/** Upper-arc layout: the two most frequent actions (Study & Known) sit at the
 *  top-center crown for fast upward flicks; Ignore & Star sit at the wings. */
export const TRIAGE_BUBBLES: readonly TriageBubbleDef[] = [
  { action: 'ignored', label: 'Ignore', angleDeg: 158 },
  { action: 'inStudy', label: 'Study', angleDeg: 112 },
  { action: 'known', label: 'Known', angleDeg: 68 },
  { action: 'favorite', label: 'Star', angleDeg: 22 },
]

/** Distance from the hub center to each bubble's center (px). */
export const TRIAGE_RADIUS = 76
/** Inner cancel radius around the hub: releasing here does nothing. */
export const TRIAGE_DEAD_ZONE = 26
/** Outer cancel radius: pulling way past the bubbles cancels safely. */
export const TRIAGE_MAX_DIST = 260
/** Touch hold duration (ms) before entering triage mode (lets scrolling win). */
export const TRIAGE_HOLD_MS = 200
/** Mouse drag distance (px) that opens triage immediately without waiting. */
export const TRIAGE_MOUSE_DRAG_PX = 8
/** Touch movement (px) before hold completes that cancels triage for scrolling. */
export const TRIAGE_TOUCH_SLOP_PX = 10

const TOP_FLIP_THRESHOLD = 168
const HORIZ_MARGIN = 104
const PILL_OFFSET = 54

export interface TriageBubblePos {
  action: TriageAction
  label: string
  /** Offset from hub center (px). */
  dx: number
  dy: number
  /** Viewport coordinates (px). */
  x: number
  y: number
}

export interface TriageLayout {
  /** Original tapped word center in viewport coordinates. */
  anchorX: number
  anchorY: number
  /** Clamped hub center where the bubble arc originates. */
  hubX: number
  hubY: number
  /** True when the word is near the top edge and the arc opens downward. */
  flipped: boolean
  /** Floating meaning-preview pill anchor (centered horizontally at pillX). */
  pillX: number
  pillY: number
  bubbles: TriageBubblePos[]
}

function clamp(v: number, min: number, max: number): number {
  if (min > max) return (min + max) / 2
  return Math.max(min, Math.min(max, v))
}

/** Compute viewport-safe coordinates for the radial bubble arc and floating
 *  meaning pill around a pressed word. */
export function computeTriageLayout(
  anchorX: number,
  anchorY: number,
  viewportW: number,
  viewportH: number,
): TriageLayout {
  const flipped = anchorY < TOP_FLIP_THRESHOLD
  const padX = Math.min(HORIZ_MARGIN, viewportW / 2)
  const hubX = clamp(anchorX, padX, viewportW - padX)
  const hubY = clamp(anchorY, 24, Math.max(24, viewportH - 24))
  const signY = flipped ? 1 : -1

  const bubbles: TriageBubblePos[] = TRIAGE_BUBBLES.map((b) => {
    const rad = (b.angleDeg * Math.PI) / 180
    const dx = Math.round(Math.cos(rad) * TRIAGE_RADIUS)
    const dy = Math.round(signY * Math.sin(rad) * TRIAGE_RADIUS)
    return {
      action: b.action,
      label: b.label,
      dx,
      dy,
      x: hubX + dx,
      y: hubY + dy,
    }
  })

  const pillPad = Math.min(130, viewportW / 2)
  const pillX = clamp(hubX, pillPad, viewportW - pillPad)
  const pillY = flipped
    ? Math.min(viewportH - 56, hubY + TRIAGE_RADIUS + PILL_OFFSET)
    : Math.max(18, hubY - TRIAGE_RADIUS - PILL_OFFSET)

  return { anchorX, anchorY, hubX, hubY, flipped, pillX, pillY, bubbles }
}

/** Determine which bubble sector (if any) the pointer currently targets.
 *  Uses directional pie-sector matching past `TRIAGE_DEAD_ZONE` so fast flicks
 *  lock on reliably without needing pixel-perfect aim inside a small circle. */
export function hitTestTriage(
  pointerX: number,
  pointerY: number,
  layout: TriageLayout,
  disabled?: ReadonlySet<TriageAction>,
): TriageAction | null {
  const vx = pointerX - layout.hubX
  const vy = pointerY - layout.hubY
  const dist = Math.hypot(vx, vy)
  if (dist < TRIAGE_DEAD_ZONE || dist > TRIAGE_MAX_DIST) return null

  // Dragging clearly into the opposite hemisphere cancels cleanly.
  if (!layout.flipped && vy > 36) return null
  if (layout.flipped && vy < -36) return null

  let bestAction: TriageAction | null = null
  let bestScore = 0.65 // ~49° half-cone threshold
  for (const b of layout.bubbles) {
    const score = (vx * b.dx + vy * b.dy) / (dist * TRIAGE_RADIUS)
    if (score > bestScore) {
      bestScore = score
      bestAction = b.action
    }
  }
  if (!bestAction || disabled?.has(bestAction)) return null
  return bestAction
}
