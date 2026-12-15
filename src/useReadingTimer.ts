import { useEffect, useRef, useState } from 'react'
import { bumpReading, db } from './db'
import { startOfToday } from './time'
import { useFlushLoop } from './useFlushLoop'

export interface ReadingTimer {
  /** Seconds read today, this session included — for the header clock. */
  todaySecs: number
  /** Story words read today, the open story's not-yet-banked progress
   *  included. Refreshes with the clock's tick while reading. */
  todayWords: number
  /** Best position reached in the open story, in words. The scroll measurer
   *  raises this; nothing else should lower it. */
  seen: React.RefObject<number>
  /** Credit whatever has been read so far and persist it. Safe to call often. */
  flush: () => void
  /** Point the word counters at a different story (or none, when leaving the
   *  reader). Flushes the outgoing story first. */
  adopt: (story: { id: number; wordsRead?: number } | null) => void
  /** The reader stopped the clock by hand. Words still count; time doesn't. */
  paused: boolean
  /** Auto-paused after `IDLE_MS` with no reading activity. */
  idle: boolean
  /** Automatically suspended while doing non-reading activities (translation,
   *  word family, mnemonic, generating, or typing a note). */
  suspended: boolean
  togglePause: () => void
}

/** How long the reader can go without reading activity before the clock
 *  auto-pauses into `idle`. */
export const IDLE_MS = 60 * 1000

/** How much of an unconfirmed stretch is kept when timing out into `idle`
 *  (or when backgrounded/unfocused). Everything past this is rolled back so
 *  forgetting to lock or pause never inflates reading time. */
export const IDLE_GRACE_MS = 20 * 1000

export interface ClockState {
  confirmedMs: number
  pendingStartMs: number | null
  aloudAtMs: number | null
  idle: boolean
}

export interface ClockEnv {
  now: number
  active: boolean
  hidden: boolean
  focused: boolean
  readingAloud: boolean
  paused: boolean
  suspended: boolean
}

export function initialClockState(): ClockState {
  return { confirmedMs: 0, pendingStartMs: null, aloudAtMs: null, idle: false }
}

export function displayMs(state: ClockState, now: number): number {
  const pending =
    state.pendingStartMs != null ? Math.min(IDLE_MS, Math.max(0, now - state.pendingStartMs)) : 0
  return state.confirmedMs + pending
}

export function clockTick(state: ClockState, env: ClockEnv): ClockState {
  if (!env.active || env.paused || env.suspended || env.hidden || !env.focused) {
    if (state.pendingStartMs != null) {
      const elapsed = Math.max(0, env.now - state.pendingStartMs)
      const credit =
        elapsed >= IDLE_MS
          ? IDLE_GRACE_MS
          : env.hidden || !env.focused
            ? Math.min(elapsed, IDLE_GRACE_MS)
            : elapsed
      return {
        confirmedMs: state.confirmedMs + credit,
        pendingStartMs: null,
        aloudAtMs: null,
        idle: state.idle,
      }
    }
    if (state.aloudAtMs != null) return { ...state, aloudAtMs: null }
    return state
  }

  if (env.readingAloud) {
    let confirmed = state.confirmedMs
    if (state.pendingStartMs != null) {
      const elapsed = Math.max(0, env.now - state.pendingStartMs)
      confirmed += elapsed >= IDLE_MS ? IDLE_GRACE_MS : elapsed
    }
    if (state.aloudAtMs != null) {
      confirmed += Math.min(5000, Math.max(0, env.now - state.aloudAtMs))
    }
    return { confirmedMs: confirmed, pendingStartMs: null, aloudAtMs: env.now, idle: false }
  }

  if (state.aloudAtMs != null) {
    return { confirmedMs: state.confirmedMs, pendingStartMs: env.now, aloudAtMs: null, idle: false }
  }
  if (state.idle) {
    return state.pendingStartMs != null ? { ...state, pendingStartMs: null } : state
  }
  if (state.pendingStartMs == null) {
    return { ...state, pendingStartMs: env.now }
  }
  if (env.now - state.pendingStartMs >= IDLE_MS) {
    return {
      confirmedMs: state.confirmedMs + IDLE_GRACE_MS,
      pendingStartMs: null,
      aloudAtMs: null,
      idle: true,
    }
  }
  return state
}

export function clockActivity(state: ClockState, env: ClockEnv): ClockState {
  if (!env.active || env.hidden || !env.focused || env.paused || env.suspended) return state
  if (env.readingAloud) {
    return state.idle ? { ...state, idle: false } : state
  }
  if (state.pendingStartMs != null) {
    const elapsed = Math.max(0, env.now - state.pendingStartMs)
    const credit = elapsed >= IDLE_MS ? IDLE_GRACE_MS : elapsed
    return {
      confirmedMs: state.confirmedMs + credit,
      pendingStartMs: env.now,
      aloudAtMs: null,
      idle: false,
    }
  }
  return {
    confirmedMs: state.confirmedMs,
    pendingStartMs: env.now,
    aloudAtMs: null,
    idle: false,
  }
}

const NON_READING_SELECTOR =
  'input, textarea, select, [contenteditable="true"], .rt-clock, .story-next-chapter, .story-toolbar, .story-translation, .family-sheet, .word-sheet-mnemonic, .word-sheet-sentence-note'

/** Whether an activity event comes from reading the story rather than from
 *  controls, translation, word-family/mnemonic panels, or form inputs. */
export function isReadingActivityTarget(target: EventTarget | null): boolean {
  if (target && typeof (target as Element).closest === 'function') {
    return !(target as Element).closest(NON_READING_SELECTOR)
  }
  return true
}

/** What tells us someone is there. Scroll is captured, because the story can
 *  scroll inside its own box rather than the page. */
const ACTIVITY_EVENTS = ['scroll', 'wheel', 'pointerdown', 'touchstart', 'keydown'] as const

/** The daily reading log: how long the reader spent, and how many story words
 *  they got through. Uses a Pending & Rollback model: time since the last
 *  touch stays unconfirmed until another touch arrives before `IDLE_MS`, or is
 *  capped at `IDLE_GRACE_MS` when timing out into `idle`. */
export function useReadingTimer(
  active: boolean,
  opts: { deckId?: number; readingAloud?: boolean; suspended?: boolean } = {},
): ReadingTimer {
  const deckId = opts.deckId
  const readingAloud = !!opts.readingAloud
  const suspended = !!opts.suspended

  const [baseSecs, setBaseSecs] = useState(0)
  const [displaySecs, setDisplaySecs] = useState(0)
  // Words already banked in today's log row for the active deck; the open
  // story's unbanked gain is added on top at render time.
  const [baseWords, setBaseWords] = useState(0)
  const [paused, setPaused] = useState(false)
  const [idle, setIdle] = useState(false)

  const dayRef = useRef(startOfToday())
  const deckIdRef = useRef<number | undefined>(deckId)
  const persistedSecsRef = useRef(0)
  const clockRef = useRef<ClockState>(initialClockState())

  // `high` is the mark already banked for this story, `seen` the best reached
  // now; only the difference is ever credited.
  const highRef = useRef(0)
  const seenRef = useRef(0)
  const storyRef = useRef<number | null>(null)

  const activeRef = useRef(active)
  activeRef.current = active
  const aloudRef = useRef(readingAloud)
  aloudRef.current = readingAloud
  const pausedRef = useRef(paused)
  pausedRef.current = paused
  const suspendedRef = useRef(suspended)
  suspendedRef.current = suspended

  const makeEnv = (now = Date.now(), overrides?: Partial<ClockEnv>): ClockEnv => ({
    now,
    active: activeRef.current,
    hidden: typeof document !== 'undefined' ? document.hidden : false,
    focused: typeof document !== 'undefined' ? document.hasFocus() : true,
    readingAloud: aloudRef.current,
    paused: pausedRef.current,
    suspended: suspendedRef.current,
    ...overrides,
  })

  const syncFromClock = (next: ClockState, now: number) => {
    clockRef.current = next
    setIdle(next.idle)
    setDisplaySecs(Math.floor(displayMs(next, now) / 1000))
  }

  const readBase = (r: { seconds?: number; words?: number; byDeck?: Record<number, { seconds: number; words?: number }> } | undefined, id: number | undefined) => {
    if (id !== undefined) {
      return {
        secs: r?.byDeck?.[id]?.seconds ?? 0,
        words: r?.byDeck?.[id]?.words ?? 0,
      }
    }
    return { secs: r?.seconds ?? 0, words: r?.words ?? 0 }
  }

  const persistConfirmedSeconds = () => {
    const confirmedSecs = Math.floor(clockRef.current.confirmedMs / 1000)
    const delta = confirmedSecs - persistedSecsRef.current
    if (delta > 0) {
      persistedSecsRef.current += delta
      void bumpReading(dayRef.current, { deckId: deckIdRef.current, addSeconds: delta })
    }
  }

  useEffect(() => {
    // If deck changed, settle & flush any unpersisted seconds to the previous deck first.
    if (deckIdRef.current !== deckId) {
      const now = Date.now()
      const settled = clockTick(clockRef.current, makeEnv(now, { active: false }))
      const delta = Math.floor(settled.confirmedMs / 1000) - persistedSecsRef.current
      if (delta > 0) {
        void bumpReading(dayRef.current, { deckId: deckIdRef.current, addSeconds: delta })
      }
      deckIdRef.current = deckId
      persistedSecsRef.current = 0
      syncFromClock(initialClockState(), now)
      setBaseSecs(0)
      setBaseWords(0)
    }
    const targetDay = dayRef.current
    let live = true
    void db.reading.get(targetDay).then((r) => {
      if (!live || dayRef.current !== targetDay || deckIdRef.current !== deckId) return
      const b = readBase(r, deckId)
      setBaseSecs(b.secs)
      setBaseWords(b.words)
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckId])

  // The app can live across midnight for days — a PWA is rarely relaunched —
  // so check the calendar day before persisting anything.
  const rollDay = () => {
    const today = startOfToday()
    if (today === dayRef.current) return
    const now = Date.now()
    const settled = clockTick(clockRef.current, makeEnv(now, { active: false }))
    const delta = Math.floor(settled.confirmedMs / 1000) - persistedSecsRef.current
    if (delta > 0) {
      void bumpReading(dayRef.current, { deckId: deckIdRef.current, addSeconds: delta })
    }
    dayRef.current = today
    persistedSecsRef.current = 0
    syncFromClock(initialClockState(), now)
    setBaseSecs(0)
    setBaseWords(0)
    const targetDeck = deckIdRef.current
    void db.reading.get(today).then((r) => {
      if (dayRef.current !== today || deckIdRef.current !== targetDeck) return
      const b = readBase(r, targetDeck)
      setBaseSecs(b.secs)
      setBaseWords(b.words)
    })
  }

  // Only refs are read, so this closure's identity never matters to callers.
  const flush = () => {
    rollDay()
    const id = storyRef.current
    const gained = seenRef.current - highRef.current
    // The 5s floor keeps a story opened and immediately closed — which reads as
    // 100% progress when it fits on one screen — from counting.
    if (id == null || gained <= 0 || Math.floor(displayMs(clockRef.current, Date.now()) / 1000) < 5)
      return
    const mark = seenRef.current
    highRef.current = mark
    void db.stories.update(id, { wordsRead: mark })
    void bumpReading(dayRef.current, { deckId: deckIdRef.current, addWords: gained })
    setBaseWords((w) => w + gained)
  }

  // Settle clock immediately whenever active / paused / suspended / readingAloud changes.
  useEffect(() => {
    const now = Date.now()
    const prev = clockRef.current
    const next = clockTick(prev, makeEnv(now))
    syncFromClock(next, now)
    if (!prev.idle && next.idle) persistConfirmedSeconds()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, readingAloud, paused, suspended])

  useEffect(() => {
    if (!active) return
    const tickNow = () => {
      const now = Date.now()
      const prev = clockRef.current
      const next = clockTick(prev, makeEnv(now))
      syncFromClock(next, now)
      if (!prev.idle && next.idle) persistConfirmedSeconds()
    }
    const onTouch = (e: Event) => {
      if (!isReadingActivityTarget(e.target)) return
      const now = Date.now()
      const next = clockActivity(clockRef.current, makeEnv(now))
      syncFromClock(next, now)
    }

    for (const e of ACTIVITY_EVENTS)
      window.addEventListener(e, onTouch, { capture: true, passive: true })
    document.addEventListener('visibilitychange', tickNow)
    window.addEventListener('blur', tickNow)
    window.addEventListener('focus', tickNow)
    const id = setInterval(tickNow, 1000)

    return () => {
      clearInterval(id)
      for (const e of ACTIVITY_EVENTS) window.removeEventListener(e, onTouch, { capture: true })
      document.removeEventListener('visibilitychange', tickNow)
      window.removeEventListener('blur', tickNow)
      window.removeEventListener('focus', tickNow)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  useFlushLoop(() => {
    flush()
    persistConfirmedSeconds()
  })

  const adopt = (story: { id: number; wordsRead?: number } | null) => {
    const now = Date.now()
    const settled = clockTick(clockRef.current, makeEnv(now, { active: false }))
    syncFromClock(settled, now)
    flush()
    persistConfirmedSeconds()
    if ((story?.id ?? null) !== storyRef.current) {
      pausedRef.current = false
      setPaused(false)
      if (clockRef.current.idle) {
        const woken = { ...clockRef.current, idle: false }
        syncFromClock(woken, now)
      }
    }
    storyRef.current = story?.id ?? null
    highRef.current = story?.wordsRead ?? 0
    seenRef.current = story?.wordsRead ?? 0
  }

  return {
    todaySecs: baseSecs + displaySecs,
    // Read during render on purpose: the one-second tick re-renders while
    // reading, which is when the open story's progress moves.
    todayWords: baseWords + Math.max(0, seenRef.current - highRef.current),
    seen: seenRef,
    flush,
    adopt,
    paused,
    idle,
    suspended,
    togglePause: () => {
      const now = Date.now()
      if (clockRef.current.idle && !pausedRef.current) {
        const next = clockActivity(clockRef.current, makeEnv(now, { paused: false }))
        syncFromClock(next, now)
        return
      }
      const nextPaused = !pausedRef.current
      pausedRef.current = nextPaused
      setPaused(nextPaused)
      const next = clockTick(clockRef.current, makeEnv(now, { paused: nextPaused }))
      syncFromClock(next, now)
      if (nextPaused) persistConfirmedSeconds()
    },
  }
}
