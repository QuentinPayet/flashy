import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { setCardFavorite, setCardStatus, statusOf, type WordStatus } from '../db'
import { Camera } from '../scan/camera'
import { addScannedWord, cardFor, cardMeaning, cardsByWord, markOf } from '../scan/cards'
import { filesKept } from '../scan/files'
import { Picture, type Spot } from '../scan/picture'
import type { Entry, Found, FromWorker, ScanLine, Term, ToWorker } from '../scan/types'
import { speakIn, speechSupported, stopSpeaking } from '../speech'
import { storyColorVars } from '../storyColors'
import { useDeck } from '../useDeck'
import { useSettings } from '../useSettings'
import { FavoriteButton } from './FavoriteButton'
import { Icon } from './Icon'

interface Props {
  deckId: number
  onExit: () => void
}

interface Frozen {
  number: number
  image: HTMLCanvasElement
  lines: ScanLine[]
  status: 'waiting' | 'reading' | 'finished' | 'failed'
}

/** A tapped word, and any smaller parts opened from it in turn. */
interface Chosen extends Spot {
  trail: Term[]
}

type Files = 'unasked' | 'loading' | 'ready' | 'unavailable'

const STATUSES: { key: WordStatus; label: string; add: string }[] = [
  { key: 'inStudy', label: 'In study', add: 'Add to deck' },
  { key: 'known', label: 'Known', add: 'Add as known' },
  { key: 'ignored', label: 'Ignore', add: 'Ignore' },
]

const BLOCKED =
  'The camera is blocked for Flashy. Hold the app icon, tap App info, allow the camera, then try again.'
const BROKEN =
  'The camera could not be started. Close other apps that may be using it, then try again.'

/** Marked as Chinese so phones set to Japanese or Korean don't use their own
 *  letterforms. */
function Hanzi({ children }: { children: string }) {
  return <span lang="zh-CN">{children}</span>
}

/** Point the camera at Chinese, freeze it, tap words, keep the useful ones.
 *  The frozen picture lives in memory only: it is never saved or sent. */
export function ScanPage({ deckId, onExit }: Props) {
  const { deck, cards } = useDeck(deckId)
  const settings = useSettings()

  const [files, setFiles] = useState<Files>('unasked')
  const [progress, setProgress] = useState<number | null>(null)
  const [live, setLive] = useState(false)
  const [hasLight, setHasLight] = useState(false)
  const [light, setLight] = useState(false)
  const [trouble, setTrouble] = useState('')
  const [intro, setIntro] = useState<'first' | 'again' | null>(null)
  const [frozen, setFrozen] = useState<Frozen | null>(null)
  const [chosen, setChosen] = useState<Chosen | null>(null)
  /** What the panel shows: the last word the dictionary answered for. */
  const [shown, setShown] = useState<{ chosen: Chosen; found: Found } | null>(null)

  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const cameraRef = useRef<Camera | null>(null)
  const pictureRef = useRef<Picture | null>(null)
  const workerRef = useRef<Worker | null>(null)
  const askedRef = useRef(0)
  const numberRef = useRef(0)
  // The browser's back button and the canvas report from outside React, so
  // they read what is on screen from here.
  const nowRef = useRef({ frozen, chosen })
  useLayoutEffect(() => {
    nowRef.current = { frozen, chosen }
  })

  const ask = useCallback((message: ToWorker, transfer: Transferable[] = []) => {
    workerRef.current?.postMessage(message, transfer)
  }, [])

  const startCamera = useCallback(async () => {
    const camera = cameraRef.current
    if (!camera || nowRef.current.frozen || document.hidden) return
    try {
      await camera.start()
      if (!videoRef.current?.srcObject) return // stopped while opening
      setTrouble('')
      setLive(true)
      setHasLight(camera.hasLight)
    } catch (e) {
      setLive(false)
      setIntro((cur) => cur ?? 'again')
      setTrouble(e instanceof Error && e.name === 'NotAllowedError' ? BLOCKED : BROKEN)
    }
  }, [])

  const stopCamera = useCallback(() => {
    cameraRef.current?.stop()
    setLive(false)
    setLight(false)
  }, [])

  const startWorker = useCallback(() => {
    if (workerRef.current) return
    setFiles('loading')
    const worker = new Worker(new URL('../scan/worker.ts', import.meta.url), { type: 'module' })
    workerRef.current = worker
    worker.onerror = () => setFiles('unavailable')
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      switch (data.type) {
        case 'progress':
          setProgress(data.progress)
          break
        case 'ready':
          setFiles('ready')
          break
        case 'unavailable':
          setFiles('unavailable')
          break
        case 'found': {
          const { chosen: current } = nowRef.current
          if (current && data.id === askedRef.current) setShown({ chosen: current, found: data })
          break
        }
        default:
          setFrozen((cur) => {
            if (cur?.number !== data.picture) return cur
            if (data.type === 'line') return { ...cur, lines: [...cur.lines, data.line] }
            return { ...cur, status: data.type }
          })
      }
    }
  }, [])

  const begin = useCallback(() => {
    setTrouble('')
    startWorker()
    void startCamera()
  }, [startWorker, startCamera])

  // Setting up and letting go.
  useEffect(() => {
    const camera = new Camera(videoRef.current!)
    const picture = new Picture(canvasRef.current!, (spot) => {
      const { chosen: current, frozen: on } = nowRef.current
      if (!spot) {
        if (current) history.back()
        return
      }
      const word = on?.lines[spot.line]?.words[spot.word]
      if (!word) return
      if (!current) history.pushState({ scan: 2 }, '')
      setChosen({ ...spot, trail: [{ text: word.text }] })
    })
    cameraRef.current = camera
    pictureRef.current = picture
    // Reloading on a frozen picture loses it, so start from the camera.
    if (history.state?.scan) history.replaceState(null, '')

    let gone = false
    void Promise.all([
      filesKept(),
      navigator.permissions?.query({ name: 'camera' as PermissionName }).catch(() => null),
    ]).then(([kept, permission]) => {
      if (gone) return
      // Nothing is downloaded, and the camera isn't asked for, until the
      // reader says so. After that Scan opens straight onto the camera.
      if (kept && permission?.state === 'granted') begin()
      else setIntro(kept ? 'again' : 'first')
    })
    return () => {
      gone = true
      camera.stop()
      picture.end()
      workerRef.current?.terminate()
      workerRef.current = null
      stopSpeaking()
    }
  }, [begin])

  // The phone's own back button steps out of the panel, then the picture.
  useEffect(() => {
    const onPop = ({ state }: PopStateEvent) => {
      const depth: number = state?.scan ?? 0
      const { frozen: on, chosen: current } = nowRef.current
      if (depth < 2 && current) setChosen(null)
      if (depth < 1 && on) {
        setFrozen(null)
        nowRef.current = { frozen: null, chosen: null }
        pictureRef.current?.clear()
        ask({ type: 'stop' })
        void startCamera()
      }
      // Going "forward" would lead to a picture that no longer exists.
      if ((depth === 1 && !on) || (depth === 2 && !current)) history.back()
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [ask, startCamera])

  // Let go of the camera while the app is in the background.
  const resumeRef = useRef(false)
  useEffect(() => {
    const onChange = () => {
      if (document.hidden && live) {
        resumeRef.current = true
        stopCamera()
      } else if (!document.hidden && resumeRef.current) {
        resumeRef.current = false
        void startCamera()
      }
    }
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [live, startCamera, stopCamera])

  // Read the frozen picture, as soon as there is something to read it with.
  useEffect(() => {
    if (files !== 'ready' || frozen?.status !== 'waiting') return
    const { image, number } = frozen
    const { data, width, height } = image
      .getContext('2d')!
      .getImageData(0, 0, image.width, image.height)
    ask({ type: 'read', number, picture: { data, width, height } }, [data.buffer])
    setFrozen((cur) => (cur?.number === number ? { ...cur, status: 'reading' } : cur))
  }, [files, frozen, ask])

  const known = useMemo(() => cardsByWord(cards ?? []), [cards])
  const lines = frozen?.lines
  const marks = useMemo(
    () => (lines ?? []).map((line) => line.words.map((word) => markOf(cardFor(known, word)))),
    [lines, known],
  )
  useEffect(() => {
    if (lines) pictureRef.current?.setLines(lines, marks)
  }, [lines, marks])

  const term = chosen?.trail.at(-1)
  useEffect(() => {
    if (term) ask({ type: 'lookUp', id: ++askedRef.current, term })
    else setShown(null)
  }, [term, ask])

  // Light up the chosen word and slide the picture clear of the panel.
  useLayoutEffect(() => {
    if (panelRef.current) panelRef.current.scrollTop = 0
    pictureRef.current?.choose(shown?.chosen ?? null, panelRef.current?.offsetHeight ?? 0)
  }, [shown])

  function freeze() {
    const image = cameraRef.current?.freeze()
    if (!image) return
    stopCamera()
    history.pushState({ scan: 1 }, '')
    setFrozen({ number: ++numberRef.current, image, lines: [], status: 'waiting' })
    pictureRef.current?.show(image)
  }

  // Pinching the live view zooms the camera itself.
  const pinchRef = useRef({ fingers: new Map<number, { x: number; y: number }>(), spread: 0 })
  function pinch(e: React.PointerEvent) {
    const { fingers } = pinchRef.current
    if (e.type === 'pointermove' && !fingers.has(e.pointerId)) return
    if (e.type === 'pointerup' || e.type === 'pointercancel') fingers.delete(e.pointerId)
    else fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (e.type !== 'pointermove') pinchRef.current.spread = 0
    if (fingers.size !== 2) return
    const [a, b] = fingers.values()
    const spread = Math.hypot(a.x - b.x, a.y - b.y)
    if (pinchRef.current.spread) cameraRef.current?.zoomBy(spread / pinchRef.current.spread)
    pinchRef.current.spread = spread
  }

  let message = ''
  if (files === 'unavailable') message = 'The download did not finish. Check your internet.'
  else if (files === 'loading' && progress !== null)
    message = `Getting ready: ${Math.floor(progress * 100)}%. Only needed once.`
  else if (frozen?.status === 'failed')
    message = 'This picture could not be read. Go back and try again.'
  else if (frozen && frozen.lines.length === 0)
    message =
      frozen.status === 'finished'
        ? 'No Chinese found. Try moving closer or adding light.'
        : 'Reading…'
  else if (frozen) message = 'Tap a word'
  const showMessage = !!message && !shown && (live || !!frozen)
  const showLegend = message === 'Tap a word'

  return (
    <div className="scan" style={storyColorVars(settings.storyColors)}>
      <video
        ref={videoRef}
        className="scan-view"
        hidden={!live}
        muted
        playsInline
        onPointerDown={pinch}
        onPointerMove={pinch}
        onPointerUp={pinch}
        onPointerCancel={pinch}
      />
      <canvas ref={canvasRef} className="scan-view" hidden={!frozen} />

      {!live && !frozen && intro && (
        <div className="scan-intro">
          <h1>Scan Chinese</h1>
          <p role={trouble ? 'alert' : undefined}>
            {trouble ||
              'Point the camera at a sign or menu, freeze it, then tap any word. Pictures are never saved.'}
          </p>
          <button className="scan-main" onClick={begin}>
            {trouble ? 'Try again' : 'Use the camera'}
          </button>
          {intro === 'first' && !trouble && (
            <p className="scan-small">
              The first time downloads about 40&nbsp;MB. After that it works without internet.
            </p>
          )}
        </div>
      )}

      <button
        className="scan-round left"
        aria-label={frozen ? 'Back to camera' : 'Close scanner'}
        onClick={() => (frozen ? history.go(chosen ? -2 : -1) : onExit())}
      >
        <Icon name="x" />
      </button>
      {live && hasLight && (
        <button
          className={`scan-round right${light ? ' on' : ''}`}
          aria-label="Light"
          aria-pressed={light}
          onClick={() => {
            cameraRef.current?.setLight(!light)
            setLight(!light)
          }}
        >
          <Icon name="torch" />
        </button>
      )}
      {live && <button className="scan-shutter" aria-label="Freeze the picture" onClick={freeze} />}

      {showMessage && (
        <div className={`scan-message${frozen ? '' : ' above'}`} role="status">
          {message}
          {showLegend && (
            <span className="scan-legend">
              <span className="new">New</span>
              <span className="study">In study</span>
              <span>Known</span>
            </span>
          )}
          {files === 'unavailable' && (
            <button
              onClick={() => {
                setFiles('loading')
                setProgress(null)
                ask({ type: 'retry' })
              }}
            >
              Try again
            </button>
          )}
        </div>
      )}

      {shown && frozen && chosen && (
        <section className="scan-panel" aria-label="Word" ref={panelRef}>
          {renderWord(shown.chosen, shown.found, frozen.lines[shown.chosen.line])}
        </section>
      )}
    </div>
  )

  function renderWord(at: Chosen, { entries, parts }: Found, line: ScanLine) {
    const current = at.trail.at(-1)!
    const before = at.trail.at(-2)
    const [first, ...others] = entries as [Entry | undefined, ...Entry[]]
    const card = cardFor(known, { text: current.text, simplified: first?.simplified })
    const open = (trail: Term[]) => setChosen({ ...at, trail })
    return (
      <>
        {before && (
          <button className="scan-up" onClick={() => open(at.trail.slice(0, -1))}>
            ‹ Back to <Hanzi>{before.text}</Hanzi>
          </button>
        )}
        <div className="scan-head">
          <Hanzi>{current.text}</Hanzi>
          <span className="scan-pinyin">{first?.pinyin}</span>
          {speechSupported && (
            <button
              className="btn icon-btn small ghost"
              aria-label={`Hear ${current.text}`}
              onClick={() => {
                stopSpeaking()
                void speakIn(current.text, 'zh').catch(() => {})
              }}
            >
              <Icon name="volume" />
            </button>
          )}
        </div>
        {first ? (
          <p>{first.meaning}</p>
        ) : (
          <p className="scan-quiet">Not in the dictionary. It may be a name, or misread.</p>
        )}
        {others.map((entry) => (
          <p className="scan-quiet" key={`${entry.pinyin} ${entry.meaning}`}>
            or <b>{entry.pinyin}</b>: {entry.meaning}
          </p>
        ))}
        {first && first.simplified !== current.text && !card && (
          <p className="scan-quiet">
            Saved in simplified characters: <Hanzi>{first.simplified}</Hanzi>
          </p>
        )}

        {first && deck && cards && (
          <div className="word-sheet-actions">
            {card ? (
              <div className="seg-control small">
                {STATUSES.map((s) => (
                  <button
                    key={s.key}
                    className={statusOf(card) === s.key ? 'on' : ''}
                    aria-pressed={statusOf(card) === s.key}
                    onClick={() => void setCardStatus([card.id], s.key)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            ) : (
              STATUSES.map((s) => (
                <button
                  key={s.key}
                  className={`btn small${s.key === 'inStudy' ? ' primary' : ''}`}
                  onClick={() => void addScannedWord(deckId, first, line.text, s.key)}
                >
                  {s.add}
                </button>
              ))
            )}
            <FavoriteButton
              active={!!card?.favorite}
              word={current.text}
              onToggle={() =>
                void (card
                  ? setCardFavorite([card.id], !card.favorite)
                  : addScannedWord(deckId, first, line.text, 'inStudy', true))
              }
            />
          </div>
        )}

        {parts.length > 0 && (
          <div className="scan-parts">
            {parts.map((part, i) => (
              <button key={i} onClick={() => open([...at.trail, part.term])}>
                <Hanzi>{part.term.text}</Hanzi>{' '}
                <span className="scan-pinyin">{part.entry?.pinyin}</span>
                <small>
                  {part.entry ? cardMeaning(part.entry.meaning) : 'not in the dictionary'}
                </small>
              </button>
            ))}
          </div>
        )}
        <div className="scan-line">
          {line.words.map((word, i) => (
            <button
              key={i}
              className={marks[at.line]?.[i]}
              aria-current={i === at.word}
              onClick={() => setChosen({ line: at.line, word: i, trail: [{ text: word.text }] })}
            >
              <span className="scan-pinyin">{word.pinyin}</span>
              <Hanzi>{word.text}</Hanzi>
            </button>
          ))}
        </div>
        <a className="scan-credit" href="/scan/credits.html" target="_blank" rel="noreferrer">
          Meanings: CC-CEDICT. Credits
        </a>
      </>
    )
  }
}
