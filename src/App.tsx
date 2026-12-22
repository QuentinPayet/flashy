import { useEffect, useState } from 'react'
import { updateAppBadge } from './badge'
import { checkAuth, wasAuthed } from './auth'
import { liveQuery } from 'dexie'
import { db, recordDailySnapshot, type StoryKind } from './db'
import { useLiveQuery } from 'dexie-react-hooks'
import { langCodeFor } from './speech'
import { saveSettings, useSettings } from './useSettings'
import { SimpleApp } from './simple/SimpleApp'
import { dailySheetSave } from './sheets'
import { watchAutoKnown } from './autoKnown'
import { deckToScanInto, storyToRead } from './shortcuts'
import { DeckList } from './components/DeckList'
import { DeckView } from './components/DeckView'
import { StudySrs } from './components/StudySrs'
import { StudyFlip } from './components/StudyFlip'
import { Dashboard } from './components/Dashboard'
import { Options } from './components/Options'
import { StoryPage } from './components/StoryPage'
import { ListenPage } from './components/ListenPage'
import { TranslatePage } from './components/TranslatePage'
import { CommonWordsPage } from './components/CommonWordsPage'
import { FavoritesPage } from './components/FavoritesPage'
import { ScanPage } from './components/ScanPage'
import { Login } from './components/Login'

export type Route =
  | { name: 'decks' }
  | { name: 'favorites'; lang?: string }
  | { name: 'dashboard' }
  | { name: 'options' }
  | { name: 'deck'; deckId: number }
  | { name: 'study-srs'; deckId: number }
  | { name: 'study-flip'; deckId: number }
  | { name: 'story'; deckId: number; storyId?: number }
  | { name: 'listen'; deckId: number }
  | { name: 'translate'; deckId: number; sessionId?: number }
  | { name: 'common'; deckId: number }
  | { name: 'scan'; deckId: number }
  /** Opened from the app icon's hold-down menu; becomes one of the others. */
  | { name: 'shortcut'; to: 'scan' | 'read'; lang: string }
  | { name: 'drill' }
  | { name: 'fav-flip' }
  | { name: 'fav-listen'; deckId: number }

const ROUTE_KEY = 'flashy:route'
/** Card ids for an ad-hoc drill/favorites session, kept out of the URL (there can be
 *  dozens) but in sessionStorage so a reload mid-session still works. */
const DRILL_KEY = 'flashy:drill'
const DRILL_META_KEY = 'flashy:drill-meta'

interface DrillMeta {
  from: 'dashboard' | 'favorites'
  lang?: string
  includeKnown?: boolean
}

function loadDrillIds(): number[] {
  try {
    const raw = sessionStorage.getItem(DRILL_KEY)
    const ids = raw ? JSON.parse(raw) : null
    return Array.isArray(ids) ? ids.filter((n) => typeof n === 'number') : []
  } catch {
    return []
  }
}

function loadDrillMeta(): DrillMeta {
  try {
    const raw = sessionStorage.getItem(DRILL_META_KEY)
    const parsed = raw ? (JSON.parse(raw) as Partial<DrillMeta>) : null
    if (parsed && (parsed.from === 'dashboard' || parsed.from === 'favorites')) {
      return {
        from: parsed.from,
        lang: typeof parsed.lang === 'string' ? parsed.lang : undefined,
        includeKnown: !!parsed.includeKnown,
      }
    }
  } catch {
    // ignore malformed storage
  }
  return { from: 'dashboard' }
}

function routeToHash(r: Route): string {
  switch (r.name) {
    case 'decks':
      return '#/'
    case 'favorites':
      return r.lang ? `#/favorites/${encodeURIComponent(r.lang)}` : '#/favorites'
    case 'dashboard':
      return '#/dashboard'
    case 'options':
      return '#/options'
    case 'drill':
      return '#/drill'
    case 'fav-flip':
      return '#/favorites-flip'
    case 'fav-listen':
      return `#/favorites-listen/${r.deckId}`
    case 'deck':
      return `#/deck/${r.deckId}`
    case 'study-srs':
      return `#/deck/${r.deckId}/review`
    case 'study-flip':
      return `#/deck/${r.deckId}/flip`
    case 'story':
      return `#/deck/${r.deckId}/story${r.storyId != null ? `/${r.storyId}` : ''}`
    case 'listen':
      return `#/deck/${r.deckId}/listen`
    case 'translate':
      return `#/deck/${r.deckId}/translate${r.sessionId != null ? `/${r.sessionId}` : ''}`
    case 'common':
      return `#/deck/${r.deckId}/common`
    case 'scan':
      return `#/deck/${r.deckId}/scan`
    case 'shortcut':
      return `#/${r.to}/${r.lang}`
  }
}

function hashToRoute(hash: string): Route | null {
  const path = hash.replace(/^#\/?/, '')
  if (path === '' || path === 'decks') return { name: 'decks' }
  if (path === 'favorites') return { name: 'favorites' }
  if (path.startsWith('favorites/')) {
    const lang = decodeURIComponent(path.slice('favorites/'.length))
    return { name: 'favorites', lang: lang || undefined }
  }
  if (path === 'dashboard') return { name: 'dashboard' }
  if (path === 'options') return { name: 'options' }
  if (path === 'drill') return { name: 'drill' }
  if (path === 'favorites-flip') return { name: 'fav-flip' }
  const sc = path.match(/^(scan|read)\/([a-z]+)$/)
  if (sc) return { name: 'shortcut', to: sc[1] as 'scan' | 'read', lang: sc[2] }
  const fl = path.match(/^favorites-listen\/(\d+)$/)
  if (fl) return { name: 'fav-listen', deckId: Number(fl[1]) }
  const m = path.match(/^deck\/(\d+)(?:\/(review|flip|story|listen|translate|common|scan)(?:\/(\d+))?)?$/)
  if (m) {
    const deckId = Number(m[1])
    switch (m[2]) {
      case 'review':
        return { name: 'study-srs', deckId }
      case 'flip':
        return { name: 'study-flip', deckId }
      case 'story':
        return { name: 'story', deckId, storyId: m[3] ? Number(m[3]) : undefined }
      case 'listen':
        return { name: 'listen', deckId }
      case 'translate':
        return { name: 'translate', deckId, sessionId: m[3] ? Number(m[3]) : undefined }
      case 'common':
        return { name: 'common', deckId }
      case 'scan':
        return { name: 'scan', deckId }
      default:
        return { name: 'deck', deckId }
    }
  }
  return null
}

// Cold-start fallback: the deck the user was last in, so reopening the
// app (where the URL hash may be gone) returns them there.
function loadRoute(): Route {
  try {
    const raw = localStorage.getItem(ROUTE_KEY)
    if (!raw) return { name: 'decks' }
    const saved = JSON.parse(raw) as Route
    // Restore the deck view itself, not a deep study/story/listen session.
    if ('deckId' in saved && typeof saved.deckId === 'number') {
      return { name: 'deck', deckId: saved.deckId }
    }
    if (
      saved.name === 'dashboard' ||
      saved.name === 'options' ||
      saved.name === 'decks' ||
      saved.name === 'favorites'
    ) {
      return saved
    }
  } catch {
    // ignore malformed storage
  }
  return { name: 'decks' }
}

function initialRoute(): Route {
  // An explicit, non-root hash (a shared/bookmarked link) wins; otherwise
  // fall back to where the user last was.
  const fromHash = hashToRoute(window.location.hash)
  if (fromHash && fromHash.name !== 'decks') return fromHash
  return loadRoute()
}

async function resolveShortcut(to: 'scan' | 'read', lang: string): Promise<Route> {
  const [decks, stories] = await Promise.all([db.decks.toArray(), db.stories.toArray()])
  if (to === 'read') {
    const story = storyToRead(decks, stories, lang)
    if (story) return { name: 'story', deckId: story.deckId, storyId: story.id }
  } else {
    const deckId = deckToScanInto(decks, stories, await db.cards.toArray(), lang)
    if (deckId !== undefined) return { name: 'scan', deckId }
  }
  return { name: 'decks' }
}

/** Sign-in, the background jobs and the theme, around whichever of the two
 *  faces of the app is showing: simple mode or the full one. */
export default function App() {
  const [authed, setAuthed] = useState<boolean | null>(() => wasAuthed() || null)
  const settings = useSettings()
  // Until somebody chooses: simple, unless there are decks in other languages.
  const simple = useLiveQuery(async () => {
    const chosen = (await db.settings.get('app'))?.simpleMode
    if (chosen !== undefined) return chosen
    return (await db.decks.toArray()).every((d) => langCodeFor(d.language) === 'en')
  })

  // A device that has signed in before opens straight away and is checked in
  // the background: on a network that blocks the server, waiting for the
  // answer meant a blank screen. A real refusal still brings up the login.
  useEffect(() => {
    checkAuth().then(setAuthed)
    // Ask the browser not to evict the database. Everything — decks, review
    // history, saved stories — lives in IndexedDB, and Safari clears storage
    // for sites left unused for a week unless it is marked persistent.
    void navigator.storage?.persist?.().catch(() => {})
  }, [])

  // Today's word-bank snapshot. Taken at open, then kept current: it used to
  // be written once per launch, which froze the day's row at whatever the bank
  // was that morning. Every word added afterwards missed it, and once the day
  // turned, that lowball became the permanent history for the day — so the
  // growth chart read consistently under the real bank. The row is keyed by
  // day and overwritten, so re-recording only ever corrects it.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    // Debounced, because a CSV import or a bulk status change fires this once
    // per write and each run reads the whole card table.
    const schedule = () => {
      clearTimeout(timer)
      timer = setTimeout(() => void recordDailySnapshot(), 3000)
    }
    void recordDailySnapshot()
    // Any card mutation re-runs the observed count, which covers adds and
    // deletes; leaving the tab catches a study session that only moved cards
    // between states, where the count never changed.
    const sub = liveQuery(() => db.cards.count()).subscribe({ next: schedule, error: () => {} })
    const onHide = () => {
      if (document.visibilityState === 'hidden') void recordDailySnapshot()
    }
    document.addEventListener('visibilitychange', onHide)
    return () => {
      clearTimeout(timer)
      sub.unsubscribe()
      document.removeEventListener('visibilitychange', onHide)
    }
  }, [])

  // Forms of known words (namamu, while nama is known) kept known — see
  // `autoKnown.ts`.
  useEffect(() => watchAutoKnown(), [])

  // The Google Sheet, once a day: at the first open of the day, or the first
  // time the app comes back to the front after midnight — an installed app
  // can sit open in the background for days without ever reloading.
  useEffect(() => {
    void dailySheetSave()
    const onShow = () => {
      if (document.visibilityState === 'visible') void dailySheetSave()
    }
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [])

  // Force light/dark, or clear the override to follow the OS (the default CSS
  // already reacts to prefers-color-scheme).
  useEffect(() => {
    const root = document.documentElement
    if (settings.theme === 'system') delete root.dataset.theme
    else root.dataset.theme = settings.theme
  }, [settings.theme])

  if (authed === null || simple === undefined) return null
  if (!authed) return <Login onSuccess={() => setAuthed(true)} />
  if (!simple) return <FullApp />
  return (
    <SimpleApp
      onFullMode={() => {
        history.replaceState(null, '', '#/')
        void saveSettings({ simpleMode: false })
      }}
    />
  )
}

function FullApp() {
  const [route, setRoute] = useState<Route>(initialRoute)
  const [storyDraft, setStoryDraft] = useState<{
    deckId: number
    kind: StoryKind
    topic?: string
    targetWords?: string[]
  } | null>(null)
  const [drillIds, setDrillIds] = useState<number[]>(loadDrillIds)
  const [drillMeta, setDrillMeta] = useState<DrillMeta>(loadDrillMeta)

  // Reflect the route in the URL hash (for back/forward + shareable links)
  // and remember it so reopening the app returns the user where they were.
  useEffect(() => {
    const desired = routeToHash(route)
    if (window.location.hash !== desired) window.location.hash = desired
    try {
      localStorage.setItem(ROUTE_KEY, JSON.stringify(route))
    } catch {
      // ignore storage failures (e.g. private mode)
    }
  }, [route])

  useEffect(() => {
    if (route.name !== 'shortcut') return
    let stale = false
    void resolveShortcut(route.to, route.lang)
      .catch((): Route => ({ name: 'decks' }))
      .then((next) => {
        if (stale) return
        // Replaced, not pushed: going back must not land on the shortcut and
        // be sent straight here again.
        history.replaceState(null, '', routeToHash(next))
        setRoute(next)
      })
    return () => {
      stale = true
    }
  }, [route])

  // React to back/forward and manual hash edits.
  useEffect(() => {
    const onHash = () => {
      const r = hashToRoute(window.location.hash)
      if (r) setRoute((prev) => (routeToHash(prev) === routeToHash(r) ? prev : r))
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  // Keep the PWA icon badge in sync with the due count
  useEffect(() => {
    updateAppBadge()
  }, [route])

  if (route.name === 'shortcut') return null

  // Fills the whole screen, so it stands outside the shell and its header.
  if (route.name === 'scan') {
    return (
      <ScanPage
        key={route.deckId}
        deckId={route.deckId}
        onExit={() => setRoute({ name: 'deck', deckId: route.deckId })}
      />
    )
  }

  const navLink = (name: 'decks' | 'favorites' | 'dashboard' | 'options', label: string) => (
    <button
      className={`nav-link${route.name === name ? ' active' : ''}`}
      onClick={() => setRoute({ name } as Route)}
    >
      {label}
    </button>
  )

  function startCardSession(ids: number[], meta: DrillMeta, nextRoute: Route) {
    setDrillIds(ids)
    setDrillMeta(meta)
    try {
      sessionStorage.setItem(DRILL_KEY, JSON.stringify(ids))
      sessionStorage.setItem(DRILL_META_KEY, JSON.stringify(meta))
    } catch {
      // ignore storage failures (e.g. private mode)
    }
    setRoute(nextRoute)
  }

  const exitCardSession = () => {
    if (drillMeta.from === 'favorites') {
      setRoute({ name: 'favorites', lang: drillMeta.lang })
    } else {
      setRoute({ name: 'dashboard' })
    }
  }

  const inDeckFlow =
    route.name === 'deck' ||
    route.name === 'study-srs' ||
    route.name === 'study-flip' ||
    route.name === 'story' ||
    route.name === 'listen' ||
    route.name === 'translate' ||
    route.name === 'common'

  const inSessionFlow =
    route.name === 'drill' || route.name === 'fav-flip' || route.name === 'fav-listen'

  return (
    <div className="shell">
      <header className="topbar">
        <button className="brand" onClick={() => setRoute({ name: 'decks' })}>
          <span className="brand-dot" />
          Flashy
        </button>
        <nav className="nav">
          {navLink('decks', 'Accueil')}
          {navLink('favorites', 'Favoris')}
          {navLink('dashboard', 'Progrès')}
          {navLink('options', 'Réglages')}
        </nav>
        <div className="spacer" />
        <button className="btn small" onClick={() => void saveSettings({ simpleMode: true })}>
          Mode simple
        </button>
        {(inDeckFlow || inSessionFlow) && (
          <button
            className="btn ghost small"
            onClick={() =>
              inSessionFlow
                ? exitCardSession()
                : route.name === 'deck'
                  ? setRoute({ name: 'decks' })
                  : setRoute({ name: 'deck', deckId: (route as { deckId: number }).deckId })
            }
          >
            ← Retour
          </button>
        )}
      </header>

      {route.name === 'decks' && (
        <div className="view" key="decks">
          <DeckList
            onOpen={(deckId) => setRoute({ name: 'deck', deckId })}
            onOpenStory={(deckId, storyId) => setRoute({ name: 'story', deckId, storyId })}
            onNewStory={(deckId) => setRoute({ name: 'story', deckId })}
            onNewDialogue={(deckId) => {
              setStoryDraft({ deckId, kind: 'dialogue' })
              setRoute({ name: 'story', deckId })
            }}
            onOpenPaste={(deckId) => {
              setStoryDraft({ deckId, kind: 'paste' })
              setRoute({ name: 'story', deckId })
            }}
            onScan={(deckId) => setRoute({ name: 'scan', deckId })}
            onFavorites={(lang) => setRoute({ name: 'favorites', lang })}
            onDashboard={() => setRoute({ name: 'dashboard' })}
          />
        </div>
      )}
      {route.name === 'favorites' && (
        <div className="view" key="favorites">
          <FavoritesPage
            initialLang={route.lang}
            onSelectLang={(lang) => setRoute({ name: 'favorites', lang })}
            onOpenDeck={(deckId) => setRoute({ name: 'deck', deckId })}
            onStudySrs={(ids, lang) =>
              startCardSession(
                ids,
                { from: 'favorites', lang, includeKnown: true },
                { name: 'drill' },
              )
            }
            onStudyFlip={(ids, lang) =>
              startCardSession(
                ids,
                { from: 'favorites', lang, includeKnown: true },
                { name: 'fav-flip' },
              )
            }
            onListen={(deckId, ids, lang) =>
              startCardSession(
                ids,
                { from: 'favorites', lang, includeKnown: true },
                { name: 'fav-listen', deckId },
              )
            }
            onDialogue={(deckId, targetWords) => {
              setStoryDraft({ deckId, kind: 'dialogue', targetWords })
              setRoute({ name: 'story', deckId })
            }}
          />
        </div>
      )}
      {route.name === 'dashboard' && (
        <div className="view" key="dashboard">
          <Dashboard
            onOpenDeck={(deckId) => setRoute({ name: 'deck', deckId })}
            onStudy={(deckId) => setRoute({ name: 'study-srs', deckId })}
            onOpenStory={(deckId, storyId) => setRoute({ name: 'story', deckId, storyId })}
            onDrill={(ids) =>
              startCardSession(ids, { from: 'dashboard' }, { name: 'drill' })
            }
          />
        </div>
      )}
      {route.name === 'drill' && (
        <div className="view" key="drill">
          <StudySrs
            drillIds={drillIds}
            includeKnown={drillMeta.includeKnown}
            exitLabel={drillMeta.from === 'favorites' ? 'Back to favorites' : 'Back to dashboard'}
            onExit={exitCardSession}
          />
        </div>
      )}
      {route.name === 'fav-flip' && (
        <div className="view" key="fav-flip">
          <StudyFlip
            cardIds={drillIds}
            exitLabel="Back to favorites"
            onExit={exitCardSession}
          />
        </div>
      )}
      {route.name === 'fav-listen' && (
        <div className="view" key={`fav-listen-${route.deckId}`}>
          <ListenPage
            deckId={route.deckId}
            cardIds={drillIds}
            title="Listen · Favorites"
            exitLabel="Back to favorites"
            onExit={exitCardSession}
          />
        </div>
      )}
      {route.name === 'options' && (
        <div className="view" key="options">
          <Options />
        </div>
      )}
      {route.name === 'deck' && (
        <div className="view" key={`deck-${route.deckId}`}>
          <DeckView
            deckId={route.deckId}
            onStudySrs={() => setRoute({ name: 'study-srs', deckId: route.deckId })}
            onStudyFlip={() => setRoute({ name: 'study-flip', deckId: route.deckId })}
            onStory={() => setRoute({ name: 'story', deckId: route.deckId })}
            onOpenDialogue={(topic, targetWords) => {
              setStoryDraft({ deckId: route.deckId, kind: 'dialogue', topic, targetWords })
              setRoute({ name: 'story', deckId: route.deckId })
            }}
            onOpenPaste={() => {
              setStoryDraft({ deckId: route.deckId, kind: 'paste' })
              setRoute({ name: 'story', deckId: route.deckId })
            }}
            onOpenStory={(deckId, storyId) => setRoute({ name: 'story', deckId, storyId })}
            onListen={() => setRoute({ name: 'listen', deckId: route.deckId })}
            onTranslate={() => setRoute({ name: 'translate', deckId: route.deckId })}
            onCommon={() => setRoute({ name: 'common', deckId: route.deckId })}
            onScan={() => setRoute({ name: 'scan', deckId: route.deckId })}
            onDeleted={() => setRoute({ name: 'decks' })}
          />
        </div>
      )}
      {route.name === 'study-srs' && (
        <div className="view" key={`srs-${route.deckId}`}>
          <StudySrs deckId={route.deckId} onExit={() => setRoute({ name: 'deck', deckId: route.deckId })} />
        </div>
      )}
      {route.name === 'study-flip' && (
        <div className="view" key={`flip-${route.deckId}`}>
          <StudyFlip deckId={route.deckId} onExit={() => setRoute({ name: 'deck', deckId: route.deckId })} />
        </div>
      )}
      {route.name === 'story' && (
        <div className="view" key={`story-${route.deckId}`}>
          <StoryPage
            deckId={route.deckId}
            initialStoryId={route.storyId}
            initialDraft={storyDraft && storyDraft.deckId === route.deckId ? storyDraft : undefined}
            onDraftConsumed={() => setStoryDraft(null)}
            onExit={() => setRoute({ name: 'deck', deckId: route.deckId })}
          />
        </div>
      )}
      {route.name === 'listen' && (
        <div className="view" key={`listen-${route.deckId}`}>
          <ListenPage
            deckId={route.deckId}
            onExit={() => setRoute({ name: 'deck', deckId: route.deckId })}
          />
        </div>
      )}
      {route.name === 'common' && (
        <div className="view" key={`common-${route.deckId}`}>
          <CommonWordsPage
            deckId={route.deckId}
            onExit={() => setRoute({ name: 'deck', deckId: route.deckId })}
          />
        </div>
      )}
      {route.name === 'translate' && (
        <div className="view" key={`translate-${route.deckId}`}>
          <TranslatePage
            deckId={route.deckId}
            initialSessionId={route.sessionId}
            onExit={() => setRoute({ name: 'deck', deckId: route.deckId })}
          />
        </div>
      )}
    </div>
  )
}
