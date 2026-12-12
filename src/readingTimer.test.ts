import { describe, expect, it } from 'vitest'
import {
  IDLE_GRACE_MS,
  IDLE_MS,
  clockActivity,
  clockTick,
  displayMs,
  initialClockState,
  isReadingActivityTarget,
  type ClockEnv,
} from './useReadingTimer'

const baseEnv = (now = 0, overrides: Partial<ClockEnv> = {}): ClockEnv => ({
  now,
  active: true,
  hidden: false,
  focused: true,
  readingAloud: false,
  paused: false,
  suspended: false,
  ...overrides,
})

describe('useReadingTimer clock state machine', () => {
  it('confirms 100% of elapsed time when activity occurs within 1 minute', () => {
    let s = initialClockState()
    s = clockTick(s, baseEnv(1000))
    expect(s.pendingStartMs).toBe(1000)
    expect(s.confirmedMs).toBe(0)

    // 45s later, still before the 60s idle limit -> display advances, confirmed stays 0
    s = clockTick(s, baseEnv(46_000))
    expect(s.idle).toBe(false)
    expect(s.confirmedMs).toBe(0)
    expect(displayMs(s, 46_000)).toBe(45_000)

    // User scrolls at 46s -> full 45s confirmed
    s = clockActivity(s, baseEnv(46_000))
    expect(s.confirmedMs).toBe(45_000)
    expect(s.pendingStartMs).toBe(46_000)
    expect(displayMs(s, 46_000)).toBe(45_000)
  })

  it('auto-pauses at 1 minute, keeps 20s grace, and discards the remaining 40s', () => {
    let s = initialClockState()
    s = clockActivity(s, baseEnv(10_000))

    // At 59s elapsed: display shows 59s, confirmed is still 0 (so flush will not bank unconfirmed time)
    s = clockTick(s, baseEnv(69_000))
    expect(s.idle).toBe(false)
    expect(s.confirmedMs).toBe(0)
    expect(displayMs(s, 69_000)).toBe(59_000)

    // At 60s elapsed: transitions to idle, keeps only IDLE_GRACE_MS (20s)
    s = clockTick(s, baseEnv(70_000))
    expect(s.idle).toBe(true)
    expect(s.pendingStartMs).toBeNull()
    expect(s.confirmedMs).toBe(IDLE_GRACE_MS)
    expect(displayMs(s, 70_000)).toBe(20_000)

    // Further ticks while idle add nothing
    s = clockTick(s, baseEnv(300_000))
    expect(s.confirmedMs).toBe(IDLE_GRACE_MS)
    expect(displayMs(s, 300_000)).toBe(20_000)
  })

  it('resumes cleanly on reading activity after idle without crediting time away', () => {
    let s = clockActivity(initialClockState(), baseEnv(0))
    s = clockTick(s, baseEnv(IDLE_MS))
    expect(s.idle).toBe(true)
    expect(s.confirmedMs).toBe(IDLE_GRACE_MS)

    // 10 minutes later, user scrolls again
    s = clockActivity(s, baseEnv(600_000))
    expect(s.idle).toBe(false)
    expect(s.confirmedMs).toBe(IDLE_GRACE_MS)
    expect(s.pendingStartMs).toBe(600_000)
    expect(displayMs(s, 600_000)).toBe(IDLE_GRACE_MS)

    // 15s later user taps a word -> 20s + 15s confirmed
    s = clockActivity(s, baseEnv(615_000))
    expect(s.confirmedMs).toBe(35_000)
  })

  it('caps unconfirmed tail at 20s when tab is hidden or loses focus', () => {
    let s = clockActivity(initialClockState(), baseEnv(0))
    s = clockTick(s, baseEnv(45_000, { hidden: true }))
    expect(s.confirmedMs).toBe(IDLE_GRACE_MS)
    expect(s.pendingStartMs).toBeNull()

    // Short (<20s) stretch before blur keeps exact elapsed
    let s2 = clockActivity(initialClockState(), baseEnv(100_000))
    s2 = clockTick(s2, baseEnv(112_000, { focused: false }))
    expect(s2.confirmedMs).toBe(12_000)
    expect(s2.pendingStartMs).toBeNull()
  })

  it('freezes on suspended or paused, credits up to that moment, and ignores activity until resumed', () => {
    let s = clockActivity(initialClockState(), baseEnv(0))
    // User opens translation after 25s -> 25s confirmed, clock frozen
    s = clockTick(s, baseEnv(25_000, { suspended: true }))
    expect(s.confirmedMs).toBe(25_000)
    expect(s.pendingStartMs).toBeNull()

    // Activity while suspended is ignored
    s = clockActivity(s, baseEnv(50_000, { suspended: true }))
    expect(s.confirmedMs).toBe(25_000)
    expect(s.pendingStartMs).toBeNull()

    // Manual pause behaves identically
    s = clockTick(s, baseEnv(55_000, { paused: true }))
    s = clockActivity(s, baseEnv(70_000, { paused: true }))
    expect(s.confirmedMs).toBe(25_000)
    expect(s.pendingStartMs).toBeNull()

    // Resuming starts a fresh stretch without crediting the suspended gap
    s = clockTick(s, baseEnv(80_000))
    expect(s.confirmedMs).toBe(25_000)
    expect(s.pendingStartMs).toBe(80_000)
  })

  it('credits continuously during read-aloud without touch, and stops when paused/hidden/suspended', () => {
    let s = clockTick(initialClockState(), baseEnv(0, { readingAloud: true }))
    expect(s.aloudAtMs).toBe(0)
    s = clockTick(s, baseEnv(1000, { readingAloud: true }))
    s = clockTick(s, baseEnv(2000, { readingAloud: true }))
    expect(s.confirmedMs).toBe(2000)

    // Paused stops read-aloud counting
    s = clockTick(s, baseEnv(3000, { readingAloud: true, paused: true }))
    expect(s.confirmedMs).toBe(2000)
    expect(s.aloudAtMs).toBeNull()

    // Hidden stops read-aloud counting
    s = clockTick(s, baseEnv(4000, { readingAloud: true }))
    s = clockTick(s, baseEnv(5000, { readingAloud: true, hidden: true }))
    expect(s.confirmedMs).toBe(2000)

    // Suspended stops read-aloud counting
    s = clockTick(s, baseEnv(6000, { readingAloud: true }))
    s = clockTick(s, baseEnv(7000, { readingAloud: true, suspended: true }))
    expect(s.confirmedMs).toBe(2000)
  })
})

describe('isReadingActivityTarget', () => {
  const mockEl = (matched: string | null) =>
    ({
      closest: (selector: string) =>
        matched && selector.includes(matched) ? ({} as Element) : null,
    }) as unknown as EventTarget

  it('rejects non-reading targets and accepts story prose or document scroll', () => {
    expect(isReadingActivityTarget(null)).toBe(true)
    expect(isReadingActivityTarget({} as EventTarget)).toBe(true)
    expect(isReadingActivityTarget(mockEl(null))).toBe(true)

    for (const sel of [
      'textarea',
      'input',
      '.rt-clock',
      '.story-translation',
      '.family-sheet',
      '.word-sheet-mnemonic',
      '.word-sheet-sentence-note',
      '.story-next-chapter',
      '.story-toolbar',
    ]) {
      expect(isReadingActivityTarget(mockEl(sel))).toBe(false)
    }
  })
})
