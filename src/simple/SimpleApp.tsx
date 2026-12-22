import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  bumpReading,
  db,
  inRotation,
  newCardDefaults,
  type Card,
  type Deck,
  type SavedStory,
} from '../db'
import { ApiError, defineWords } from '../ai'
import { updateAppBadge } from '../badge'
import { rootCandidates } from '../lemma'
import { langCodeFor } from '../speech'
import { schedule } from '../srs'
import { countWords } from '../text'
import { startOfToday } from '../time'
import { saveSettings, useSettings } from '../useSettings'
import { isLetter, markLetters, pickWords, sameSpelling, shuffledLetters, spellable } from './spelling'
import {
  defKey,
  linesOf,
  pieceAt,
  piecesOf,
  writeSimpleStory,
  type SimpleLevel,
} from './story'
import { hush, missingVoices, say, spellAloud } from './voice'
import './simple.css'

/** Simple mode: English for a French speaker who reads with difficulty.
 *
 *  Three rules hold on every screen. One thing to do at a time, on big
 *  buttons that always sit in the same place. Everything can be heard — the
 *  buttons too. And nothing is ever lost or broken by a wrong tap. */

type Screen =
  | { name: 'home' }
  | { name: 'new' }
  | { name: 'stories' }
  | { name: 'read'; id: number }
  | { name: 'spell'; storyId?: number }
  | { name: 'words' }
  | { name: 'settings' }

const PREFIX = '#/simple/'
const SLOW = 0.75

function toHash(s: Screen): string {
  if (s.name === 'read') return `${PREFIX}read/${s.id}`
  if (s.name === 'spell' && s.storyId !== undefined) return `${PREFIX}spell/${s.storyId}`
  return `${PREFIX}${s.name}`
}

function fromHash(hash: string): Screen {
  const [name, id] = hash.startsWith(PREFIX) ? hash.slice(PREFIX.length).split('/') : ['home']
  if (name === 'read' && Number(id)) return { name, id: Number(id) }
  if (name === 'spell') return { name, storyId: Number(id) || undefined }
  if (name === 'new' || name === 'stories' || name === 'words' || name === 'settings') return { name }
  return { name: 'home' }
}

/** The English deck everything here goes into, made the first time. In one
 *  transaction, so two calls at once can't make two. */
function ensureDeck(): Promise<Deck> {
  return db.transaction('rw', db.decks, async () => {
    const all = await db.decks.toArray()
    const found = all.find(
      (d) => langCodeFor(d.language) === 'en' && langCodeFor(d.meaningLanguage ?? '') === 'fr',
    )
    if (found) return found
    const deck = { name: 'Anglais', language: 'English', meaningLanguage: 'French', createdAt: Date.now() }
    const id = await db.decks.add(deck)
    return { ...deck, id }
  })
}

const TOPICS: { emoji: string; label: string; topic: string }[] = [
  { emoji: '☕', label: 'Au café', topic: 'ordering at a café' },
  { emoji: '🛒', label: 'Faire les courses', topic: 'shopping for food' },
  { emoji: '👨‍👩‍👧', label: 'La famille', topic: 'a family moment at home' },
  { emoji: '🩺', label: 'Chez le médecin', topic: 'a visit to the doctor' },
  { emoji: '🔧', label: 'Au travail', topic: 'an ordinary day at work' },
  { emoji: '✈️', label: 'En voyage', topic: 'travelling, at the airport or the station' },
  { emoji: '🍽️', label: 'Au restaurant', topic: 'a meal in a restaurant' },
  { emoji: '👋', label: 'Rencontrer quelqu’un', topic: 'meeting someone new and introducing yourself' },
  { emoji: '🏡', label: 'La maison', topic: 'a small job around the house or garden' },
  { emoji: '🐶', label: 'Les animaux', topic: 'a pet and its owner' },
]

function frenchError(e: unknown): string {
  if (typeof navigator !== 'undefined' && !navigator.onLine)
    return 'Il n’y a pas d’internet. Vous pouvez relire une histoire déjà faite.'
  if (e instanceof ApiError && e.status === 401)
    return 'Il faut entrer à nouveau le mot de passe. Fermez l’application, puis ouvrez-la.'
  if (e instanceof ApiError && e.status === 429)
    return 'Trop d’histoires pour le moment. Attendez un peu, puis réessayez.'
  return 'Ça n’a pas marché. Appuyez sur Réessayer.'
}

/** Reads a French text aloud: next to every button and every instruction. */
function Hear({ text }: { text: string }) {
  return (
    <button
      className="s-hear"
      aria-label={`Écouter : ${text}`}
      onClick={(e) => {
        e.stopPropagation()
        void say({ text, lang: 'fr' })
      }}
    >
      🔊
    </button>
  )
}

function Tile(p: { emoji: string; label: string; detail?: string; main?: boolean; onClick: () => void }) {
  return (
    <div className={`s-tile${p.main ? ' main' : ''}`}>
      <button className="s-tile-go" onClick={p.onClick}>
        <span className="s-emoji" aria-hidden="true">
          {p.emoji}
        </span>
        <span>
          <b>{p.label}</b>
          {p.detail && <small>{p.detail}</small>}
        </span>
      </button>
      <Hear text={p.detail ? `${p.label}. ${p.detail}` : p.label} />
    </div>
  )
}

function Page({ title, onHome, children }: { title: string; onHome?: () => void; children: ReactNode }) {
  return (
    <div className="s-page">
      <header className="s-head">
        {onHome && (
          <button className="s-home" onClick={onHome}>
            🏠 Accueil
          </button>
        )}
        <h1>{title}</h1>
        <Hear text={title} />
      </header>
      {children}
    </div>
  )
}

export function SimpleApp({ onFullMode }: { onFullMode: () => void }) {
  const [deck, setDeck] = useState<Deck | null>(null)
  const [screen, setScreen] = useState<Screen>(() => fromHash(window.location.hash))

  useEffect(() => {
    void ensureDeck().then(setDeck)
    document.documentElement.lang = 'fr'
    return () => {
      hush()
      document.documentElement.lang = 'en'
    }
  }, [])

  // The phone's own back button walks back through the screens.
  useEffect(() => {
    if (!window.location.hash.startsWith(PREFIX)) history.replaceState(null, '', toHash({ name: 'home' }))
    const onHash = () => {
      hush()
      setScreen(fromHash(window.location.hash))
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const go = (s: Screen) => {
    window.location.hash = toHash(s)
  }
  const home = () => go({ name: 'home' })

  if (!deck) return null
  switch (screen.name) {
    case 'new':
      return <NewStory deck={deck} onHome={home} onReady={(id) => go({ name: 'read', id })} />
    case 'read':
      return (
        <Reader
          key={screen.id}
          deck={deck}
          id={screen.id}
          onHome={home}
          onSpell={() => go({ name: 'spell', storyId: screen.id })}
          onNew={() => go({ name: 'new' })}
        />
      )
    case 'spell':
      return (
        <Spell
          key={screen.storyId ?? 'all'}
          deck={deck}
          storyId={screen.storyId}
          onHome={home}
          onNew={() => go({ name: 'new' })}
        />
      )
    case 'words':
      return <Words deck={deck} onHome={home} />
    case 'stories':
      return <Stories deck={deck} onHome={home} onOpen={(id) => go({ name: 'read', id })} />
    case 'settings':
      return <Settings onHome={home} onFullMode={onFullMode} />
    default:
      return <Home deck={deck} go={go} />
  }
}

function useStories(deck: Deck): SavedStory[] | undefined {
  return useLiveQuery(async () => {
    const all = await db.stories.where('deckId').equals(deck.id).toArray()
    return all
      .filter((s) => s.simple)
      .sort((a, b) => (b.lastOpenedAt ?? b.createdAt) - (a.lastOpenedAt ?? a.createdAt))
  }, [deck.id])
}

function useCards(deck: Deck): Card[] | undefined {
  return useLiveQuery(() => db.cards.where('deckId').equals(deck.id).toArray(), [deck.id])
}

function Home({ deck, go }: { deck: Deck; go: (s: Screen) => void }) {
  const stories = useStories(deck)
  const cards = useCards(deck)
  const [missing, setMissing] = useState<('en' | 'fr')[]>([])
  useEffect(() => {
    void missingVoices().then(setMissing)
  }, [])
  if (!stories || !cards) return null
  const open = stories.find((s) => !s.finishedAt)
  const mine = cards.filter((c) => !c.ignored)
  return (
    <Page title="Bonjour !">
      {missing.includes('en') && (
        <p className="s-warn">
          Ce téléphone n’a pas de voix anglaise. Il faut l’installer dans les réglages du téléphone
          (synthèse vocale).
        </p>
      )}
      {open && (
        <Tile
          main
          emoji="▶️"
          label="Continuer l’histoire"
          detail={open.summary || undefined}
          onClick={() => go({ name: 'read', id: open.id })}
        />
      )}
      <Tile main={!open} emoji="📖" label="Nouvelle histoire" onClick={() => go({ name: 'new' })} />
      {mine.some((c) => inRotation(c) && spellable(c.word)) && (
        <Tile emoji="✏️" label="Écrire les mots" onClick={() => go({ name: 'spell' })} />
      )}
      {mine.length > 0 && (
        <Tile
          emoji="⭐"
          label="Mes mots"
          detail={`${mine.length} ${mine.length > 1 ? 'mots' : 'mot'}`}
          onClick={() => go({ name: 'words' })}
        />
      )}
      {stories.length > 0 && (
        <Tile emoji="📚" label="Mes histoires" onClick={() => go({ name: 'stories' })} />
      )}
      <button className="s-quiet" onClick={() => go({ name: 'settings' })}>
        ⚙️ Réglages
      </button>
    </Page>
  )
}

function NewStory(p: { deck: Deck; onHome: () => void; onReady: (id: number) => void }) {
  const { deck, onHome, onReady } = p
  const settings = useSettings()
  const cards = useCards(deck)
  const stories = useStories(deck)
  const [busy, setBusy] = useState<string | null>(null)
  const [failed, setFailed] = useState<{ topic: string; message: string } | null>(null)
  // Leaving while it is being written keeps the story, but doesn't pull the
  // reader back out of wherever they went.
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])

  async function make(topic: string) {
    if (busy) return
    setBusy(topic)
    setFailed(null)
    void say({ text: 'J’écris votre histoire. Attendez un petit moment.', lang: 'fr' })
    try {
      const record = await writeSimpleStory({
        deck,
        topic,
        level: (settings.simpleLevel ?? 1) as SimpleLevel,
        learning: pickWords(cards ?? []).map((c) => c.word),
        avoidTitles: (stories ?? []).slice(0, 8).map((s) => s.title),
      })
      const id = await db.stories.add(record)
      if (here.current) onReady(id)
    } catch (e) {
      const message = frenchError(e)
      if (here.current) {
        setFailed({ topic, message })
        void say({ text: message, lang: 'fr' })
      }
    } finally {
      setBusy(null)
    }
  }

  if (busy)
    return (
      <Page title="J’écris votre histoire…" onHome={onHome}>
        <div className="s-wait" role="status">
          <span aria-hidden="true">✍️</span>
          <p>Attendez un petit moment.</p>
        </div>
      </Page>
    )
  if (failed)
    return (
      <Page title="Oups !" onHome={onHome}>
        <p className="s-text">
          {failed.message} <Hear text={failed.message} />
        </p>
        <button className="s-big" onClick={() => void make(failed.topic)}>
          🔄 Réessayer
        </button>
      </Page>
    )
  return (
    <Page title="Choisissez un sujet" onHome={onHome}>
      {TOPICS.map((t) => (
        <Tile key={t.topic} emoji={t.emoji} label={t.label} onClick={() => void make(t.topic)} />
      ))}
    </Page>
  )
}

type Gloss = { word: string; meaning: string; emoji?: string }

/** Which card a story word belongs to: itself, or the plain word behind it. */
function cardFor(cards: Card[], word: string): Card | undefined {
  const byKey = new Map(cards.map((c) => [defKey(c.word), c]))
  for (const k of rootCandidates(defKey(word), 'en')) {
    const hit = byKey.get(k)
    if (hit) return hit
  }
  return undefined
}

async function learnWord(deck: Deck, g: Gloss, line?: { text: string; translation: string }) {
  await db.cards.add({
    deckId: deck.id,
    word: g.word,
    meaning: g.meaning,
    emoji: g.emoji,
    example: line?.text ?? '',
    exampleTranslation: line?.translation,
    ...newCardDefaults(),
  })
}

function Reader(p: {
  deck: Deck
  id: number
  onHome: () => void
  onSpell: () => void
  onNew: () => void
}) {
  const { deck, id, onHome, onSpell, onNew } = p
  const settings = useSettings()
  const rate = settings.simpleRate ?? SLOW
  const story = useLiveQuery(async () => (await db.stories.get(id)) ?? null, [id])
  const cards = useCards(deck)
  const [at, setAt] = useState<number | null>(null)
  const [spoken, setSpoken] = useState(-1)
  const [french, setFrench] = useState(false)
  const [picked, setPicked] = useState<Gloss | null>(null)
  /** The word last tapped, so a slow look-up can't speak over a newer tap. */
  const wanted = useRef('')
  const lines = useMemo(() => (story ? linesOf(story) : []), [story])

  // Pick up at the sentence it was left on.
  if (story && at === null) setAt(story.finishedAt ? 0 : Math.min(story.bookmark ?? 0, lines.length - 1))
  const line = at === null ? undefined : lines[at]
  const pieces = useMemo(() => (line ? piecesOf(line.text) : []), [line])

  const read = (slower = false) => {
    if (!line) return
    wanted.current = ''
    setPicked(null)
    void say({
      text: line.text,
      lang: 'en',
      rate: slower ? Math.max(0.4, rate - 0.25) : rate,
      onChar: (i) => setSpoken(pieceAt(pieces, i)),
    }).then((done) => done && setSpoken(-1))
  }

  // Each new sentence reads itself.
  const loaded = !!line
  useEffect(() => {
    if (!loaded) return
    void db.stories.update(id, { lastOpenedAt: Date.now() })
    const t = setTimeout(() => read(), 250)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, loaded, id])

  if (story === undefined || !cards) return null
  if (story === null)
    return (
      <Page title="Cette histoire n’existe plus" onHome={onHome}>
        <></>
      </Page>
    )
  if (at === null) return null

  const move = (to: number) => {
    hush()
    wanted.current = ''
    setSpoken(-1)
    setFrench(false)
    setPicked(null)
    setAt(to)
    if (to < lines.length) void db.stories.update(id, { bookmark: to })
    else if (!story.finishedAt) {
      void db.stories.update(id, { finishedAt: Date.now(), bookmark: undefined })
      void bumpReading(startOfToday(), { deckId: deck.id, addWords: countWords(story.story, 'en') })
    }
  }

  if (!line)
    return (
      <Page title="Bravo ! Histoire finie." onHome={onHome}>
        <Tile main emoji="✏️" label="Écrire les mots de l’histoire" onClick={onSpell} />
        <Tile emoji="🔁" label="Réécouter l’histoire" onClick={() => move(0)} />
        <Tile emoji="📖" label="Nouvelle histoire" onClick={onNew} />
      </Page>
    )

  function tap(token: string) {
    const key = defKey(token)
    const g = story!.glossary.find((e) => defKey(e.word) === key)
    const card = cardFor(cards!, token)
    const word = token.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '')
    const meaning = g?.meaning ?? card?.meaning ?? ''
    setSpoken(-1)
    wanted.current = word
    setPicked({ word, meaning, emoji: g?.emoji ?? card?.emoji })
    void say(
      { text: word, lang: 'en', rate },
      ...(meaning ? [{ text: meaning.replace(/\s*\(.*\)$/, ''), lang: 'fr' as const }] : []),
    )
    if (!meaning && !(story!.characterNames ?? []).some((n) => defKey(n) === key)) void lookUp(word)
  }

  /** A word the story's own list left out: asked for once, then kept. */
  async function lookUp(word: string) {
    try {
      const found = await defineWords({ deck, words: [{ word, sentence: line!.text }] })
      const got = found.get(word.toLowerCase())
      if (!got?.meaning) return
      const entry = { word, meaning: got.meaning, emoji: got.emoji, isNew: false }
      await db.stories
        .where('id')
        .equals(id)
        .modify((s) => {
          s.glossary = [...s.glossary, entry]
        })
      // Only if that word is still the one being looked at.
      if (wanted.current !== word) return
      setPicked(entry)
      void say({ text: got.meaning, lang: 'fr' })
    } catch {
      // Offline: the word was still said, and the sentence has its French.
    }
  }
  const isName = picked && (story.characterNames ?? []).some((n) => defKey(n) === defKey(picked.word))
  const saved = picked && cardFor(cards, picked.word)

  return (
    <div className="s-page s-reader">
      <header className="s-head">
        <button className="s-home" onClick={onHome}>
          🏠 Accueil
        </button>
        <span className="s-count">
          {at + 1} / {lines.length}
        </span>
      </header>
      <div className="s-bar" aria-hidden="true">
        <span style={{ width: `${((at + 1) / lines.length) * 100}%` }} />
      </div>

      <p className="s-line" lang="en">
        {pieces.map((t, i) =>
          t.word ? (
            <button key={i} className={`s-word${i === spoken ? ' on' : ''}`} onClick={() => tap(t.text)}>
              {t.text}
            </button>
          ) : (
            <span key={i}>{t.text}</span>
          ),
        )}
      </p>
      {french && <p className="s-french">{line.translation}</p>}

      {picked && (
        <div className="s-picked">
          <p>
            {picked.emoji && <span aria-hidden="true">{picked.emoji} </span>}
            <b lang="en">{picked.word}</b>
            {picked.meaning && <> = {picked.meaning}</>}
          </p>
          <div className="s-row">
            <button onClick={() => void spellAloud(picked.word, rate)}>🔤 Épeler</button>
            {saved ? (
              <span className="s-ok">✓ Dans mes mots</span>
            ) : (
              picked.meaning &&
              !isName && (
                <button onClick={() => void learnWord(deck, picked, line)}>⭐ Apprendre ce mot</button>
              )
            )}
          </div>
        </div>
      )}

      <div className="s-controls">
        <button className="s-big" onClick={() => read()}>
          🔊 Écouter
        </button>
        <div className="s-row">
          <button onClick={() => read(true)}>🐢 Lentement</button>
          <button
            onClick={() => {
              setFrench(true)
              void say({ text: line.translation, lang: 'fr' })
            }}
          >
            🇫🇷 En français
          </button>
        </div>
        <div className="s-row">
          <button disabled={at === 0} onClick={() => move(at - 1)}>
            ⬅️ Retour
          </button>
          <button className="s-next" onClick={() => move(at + 1)}>
            {at === lines.length - 1 ? 'Fin ✅' : 'Suivant ➡️'}
          </button>
        </div>
      </div>
    </div>
  )
}

/** After this many right answers a word is typed instead of built from tiles. */
const TILES_UNTIL = 2

function Spell(p: { deck: Deck; storyId?: number; onHome: () => void; onNew: () => void }) {
  const { deck, storyId, onHome, onNew } = p
  const settings = useSettings()
  const [queue, setQueue] = useState<Card[] | null>(null)
  const [at, setAt] = useState(0)
  const [round, setRound] = useState(0)

  useEffect(() => {
    let live = true
    void (async () => {
      const story = storyId === undefined ? undefined : await db.stories.get(storyId)
      const list = await db.transaction('rw', db.cards, async () => {
        const cards = await db.cards.where('deckId').equals(deck.id).toArray()
        if (!story) return pickWords(cards)
        // The story's useful words, and any the reader kept from it.
        const lines = linesOf(story)
        const out: Card[] = []
        for (const g of story.glossary) {
          if (!spellable(g.word)) continue
          const have = cardFor(cards, g.word)
          if (have) {
            if (inRotation(have) && spellable(have.word) && !out.includes(have)) out.push(have)
          } else if (g.isNew) {
            const line = lines.find((l) => piecesOf(l.text).some((t) => defKey(t.text) === defKey(g.word)))
            const card = {
              deckId: deck.id,
              word: g.word,
              meaning: g.meaning,
              emoji: g.emoji,
              example: line?.text ?? '',
              exampleTranslation: line?.translation,
              ...newCardDefaults(),
            }
            const made = { ...card, id: await db.cards.add(card) }
            cards.push(made)
            out.push(made)
          }
        }
        return pickWords(out)
      })
      if (!live) return
      setQueue(list)
      setAt(0)
    })()
    return () => {
      live = false
    }
  }, [deck.id, storyId, round])

  if (!queue) return null
  const card = queue[at]
  if (!card)
    return (
      <Page title={queue.length > 0 ? 'Bravo ! C’est fini.' : 'Pas encore de mots'} onHome={onHome}>
        {queue.length > 0 && (
          <Tile main emoji="🔁" label="Encore une fois" onClick={() => setRound((r) => r + 1)} />
        )}
        <Tile emoji="📖" label="Nouvelle histoire" onClick={onNew} />
      </Page>
    )

  async function done(perfect: boolean) {
    const grade = perfect ? 'good' : 'again'
    await db.cards.update(card.id, schedule(card, grade, settings.scheduler))
    await db.reviews.add({
      cardId: card.id,
      deckId: card.deckId,
      grade,
      ts: Date.now(),
      state: card.state,
      interval: card.interval,
    })
    void updateAppBadge()
  }

  return (
    <SpellWord
      key={`${round}-${at}`}
      card={card}
      count={`${at + 1} / ${queue.length}`}
      rate={settings.simpleRate ?? SLOW}
      onHome={onHome}
      onDone={done}
      onNext={() => {
        hush()
        setAt((i) => i + 1)
      }}
    />
  )
}

function SpellWord(p: {
  card: Card
  count: string
  rate: number
  onHome: () => void
  onDone: (perfect: boolean) => Promise<void>
  onNext: () => void
}) {
  const { card, count, rate, onHome, onDone, onNext } = p
  const word = card.word.trim()
  const typing = card.reps >= TILES_UNTIL
  const slots = useMemo(() => [...word], [word])
  const [tiles] = useState(() => shuffledLetters(word))
  const [used, setUsed] = useState<number[]>([])
  const [wrong, setWrong] = useState<number | null>(null)
  const [typed, setTyped] = useState('')
  const [marks, setMarks] = useState<{ ch: string; ok: boolean }[] | null>(null)
  const [mistakes, setMistakes] = useState(0)
  const [finished, setFinished] = useState(false)
  const [lit, setLit] = useState(-1)

  const hear = () => void say({ text: word, lang: 'en', rate })
  useEffect(() => {
    const t = setTimeout(
      () => void say({ text: card.meaning.replace(/\s*\(.*\)$/, ''), lang: 'fr' }, { text: word, lang: 'en', rate }),
      250,
    )
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The letters still to find, as positions in the word.
  const letterSlots = slots.map((_, i) => i).filter((i) => isLetter(slots[i]))
  const nextSlot = letterSlots[used.length]

  function finish(errors: number) {
    setFinished(true)
    void onDone(errors === 0)
    void spellAloud(word, rate, setLit)
  }

  function place(i: number) {
    if (finished || used.includes(i)) return
    if (tiles[i] !== slots[nextSlot].toLowerCase()) {
      setWrong(i)
      setMistakes((m) => m + 1)
      setTimeout(() => setWrong(null), 500)
      return
    }
    void say({ text: tiles[i].toUpperCase(), lang: 'en', rate })
    const next = [...used, i]
    setUsed(next)
    if (next.length === letterSlots.length) finish(mistakes)
  }

  function check() {
    if (!typed.trim()) return
    if (sameSpelling(typed, word)) {
      setMarks(null)
      finish(mistakes)
      return
    }
    setMistakes((m) => m + 1)
    setMarks(markLetters(typed, word))
    setTyped('')
    void say({ text: 'Presque. Regardez les lettres en rouge, puis écrivez encore.', lang: 'fr' }, { text: word, lang: 'en', rate })
  }

  return (
    <div className="s-page s-reader">
      <header className="s-head">
        <button className="s-home" onClick={onHome}>
          🏠 Accueil
        </button>
        <span className="s-count">{count}</span>
      </header>
      <div className="s-prompt">
        {card.emoji && <span className="s-pic">{card.emoji}</span>}
        <p>{card.meaning}</p>
      </div>

      {finished ? (
        <p className="s-spelled" lang="en">
          {slots.map((ch, i) => (
            <span key={i} className={i === lit ? 'on' : ''}>
              {ch}
            </span>
          ))}
        </p>
      ) : typing ? (
        <>
          {marks && (
            <p className="s-spelled" lang="en">
              {marks.map((m, i) => (
                <span key={i} className={m.ok ? '' : 'bad'}>
                  {m.ch}
                </span>
              ))}
            </p>
          )}
          <input
            className="s-input"
            lang="en"
            aria-label="Écrivez le mot"
            placeholder="Écrivez le mot"
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && check()}
          />
        </>
      ) : (
        <>
          <p className="s-slots" lang="en">
            {slots.map((ch, i) => (
              <span key={i} className={i === nextSlot ? 'next' : ''}>
                {!isLetter(ch) || letterSlots.indexOf(i) < used.length ? ch : ' '}
              </span>
            ))}
          </p>
          <div className="s-tiles" lang="en">
            {tiles.map((ch, i) => (
              <button
                key={i}
                className={i === wrong ? 'wrong' : ''}
                disabled={used.includes(i)}
                onClick={() => place(i)}
              >
                {ch}
              </button>
            ))}
          </div>
        </>
      )}

      <div className="s-controls">
        {finished && <p className="s-bravo">✅ {mistakes === 0 ? 'Parfait !' : 'C’est bien !'}</p>}
        <div className="s-row">
          <button onClick={hear}>🔊 Écouter</button>
          {finished ? (
            <button onClick={() => void spellAloud(word, rate, setLit)}>🔤 Épeler</button>
          ) : (
            <button
              onClick={() => {
                // Help is not a fault, but the word comes back sooner for it.
                setMistakes((m) => m + 1)
                void say({
                  text: (typing ? slots[0] : slots[nextSlot]).toUpperCase(),
                  lang: 'en',
                  rate,
                })
                if (typing) setTyped(slots[0])
                else {
                  const i = tiles.findIndex((t, k) => !used.includes(k) && t === slots[nextSlot].toLowerCase())
                  const next = [...used, i]
                  setUsed(next)
                  if (next.length === letterSlots.length) finish(1)
                }
              }}
            >
              💡 Aide
            </button>
          )}
        </div>
        {finished ? (
          <button className="s-big" onClick={onNext}>
            Suivant ➡️
          </button>
        ) : (
          typing && (
            <button className="s-big" disabled={!typed.trim()} onClick={check}>
              ✅ Vérifier
            </button>
          )
        )}
      </div>
    </div>
  )
}

function Words({ deck, onHome }: { deck: Deck; onHome: () => void }) {
  const cards = useCards(deck)
  const settings = useSettings()
  const rate = settings.simpleRate ?? SLOW
  if (!cards) return null
  const list = cards.filter((c) => !c.ignored).sort((a, b) => b.createdAt - a.createdAt)
  return (
    <Page title="Mes mots" onHome={onHome}>
      <p className="s-text">
        Appuyez sur un mot pour l’écouter. <Hear text="Appuyez sur un mot pour l’écouter." />
      </p>
      {list.map((c) => (
        <button
          key={c.id}
          className="s-item"
          onClick={() =>
            void say(
              { text: c.word, lang: 'en', rate },
              { text: c.meaning.replace(/\s*\(.*\)$/, ''), lang: 'fr' },
            )
          }
        >
          <span className="s-emoji">{c.emoji ?? '🔊'}</span>
          <span>
            <b lang="en">{c.word}</b>
            <small>{c.meaning}</small>
          </span>
        </button>
      ))}
    </Page>
  )
}

function Stories(p: { deck: Deck; onHome: () => void; onOpen: (id: number) => void }) {
  const stories = useStories(p.deck)
  if (!stories) return null
  return (
    <Page title="Mes histoires" onHome={p.onHome}>
      {stories.map((s) => (
        <Tile
          key={s.id}
          emoji={s.finishedAt ? '✅' : '📖'}
          label={s.summary || s.title}
          onClick={() => p.onOpen(s.id)}
        />
      ))}
    </Page>
  )
}

function Choice<T extends number>(p: {
  title: string
  value: T
  options: { value: T; label: string }[]
  onPick: (v: T) => void
}) {
  return (
    <section className="s-choice">
      <h2>
        {p.title} <Hear text={p.title} />
      </h2>
      {p.options.map((o) => (
        <button
          key={o.value}
          aria-pressed={o.value === p.value}
          className={o.value === p.value ? 'on' : ''}
          onClick={() => p.onPick(o.value)}
        >
          {o.value === p.value ? '✓ ' : ''}
          {o.label}
        </button>
      ))}
    </section>
  )
}

function Settings({ onHome, onFullMode }: { onHome: () => void; onFullMode: () => void }) {
  const settings = useSettings()
  return (
    <Page title="Réglages" onHome={onHome}>
      <Choice
        title="Vitesse de la voix"
        value={settings.simpleRate ?? SLOW}
        options={[
          { value: 0.6, label: '🐢 Très lente' },
          { value: SLOW, label: '🚶 Lente' },
          { value: 0.95, label: '🏃 Normale' },
        ]}
        onPick={(simpleRate) => {
          void saveSettings({ simpleRate })
          void say({ text: 'Hello, how are you?', lang: 'en', rate: simpleRate })
        }}
      />
      <Choice
        title="Difficulté des histoires"
        value={settings.simpleLevel ?? 1}
        options={[
          { value: 1, label: '🟢 Très facile' },
          { value: 2, label: '🟡 Facile' },
          { value: 3, label: '🟠 Moyen' },
        ]}
        onPick={(simpleLevel) => void saveSettings({ simpleLevel })}
      />
      <button
        className="s-quiet"
        onClick={() => {
          if (window.confirm('Ouvrir le mode complet ? Il est plus compliqué, et en anglais.')) onFullMode()
        }}
      >
        Mode complet (pour les proches)
      </button>
    </Page>
  )
}
