import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useDeck } from '../useDeck'
import { useReadingTimer } from '../useReadingTimer'
import {
  db,
  favoritePatch,
  inRotation,
  isCasual,
  newCardDefaults,
  recordWordTap,
  setCardFavorite,
  setCardStatus,
  statusOf,
  statusPatch,
  type Card,
  type NovelBlueprint,
  type NovelVibe,
  type SavedStory,
  type StoryFormat,
  type StoryKind,
  type StoryRegister,
  type StoryGloss,
  type StoryThumb,
  type WordStatus,
} from '../db'
import { dueForRecurrence, encounterStats, fadeLevel } from '../encounters'
import {
  commonStatuses,
  entriesOf,
  ordinal,
  rankBand,
  rankIndex,
  rankOf,
  unmetCommon,
  type CommonList,
} from '../commonWords'
import {
  defineWord,
  defineWords,
  defineZhCharacters,
  explainSentence,
  generateMnemonic,
  generateFamily,
  writeLearnDraft,
  writeDialogueDraft,
  buildLearnBrief,
  buildDialogueBrief,
  createTrace,
  unsuitableForStory,
  annotateStory,
  clipWords,
  ApiError,
  VOCAB_BANDS,
  DEFAULT_VOCAB_LEVEL,
  DIALOGUE_LEVELS,
  bandFor,
  bandOf,
  FREQ_BANDS,
  type DialogueLevel,
  type LearnDraftOpts,
  type StoryStep,
  type VocabLevel,
} from '../ai'
import {
  NOVEL_VIBES,
  architectNovel,
  buildArchitectPrompt,
  buildDirectorPrompt,
  generateNovelChapter,
  reviseNovelBlueprint,
  selectOptionalWords,
} from '../novel'
import { definable, missingDefinitions } from '../glossary'
import { coverage, coverageShares, difficulty, type WordKind } from '../coverage'
import { leeches } from '../stats'
import { formatDuration, startOfToday } from '../time'
import {
  clearMediaSession,
  holdAudioFocus,
  keepSpeechAlive,
  langCodeFor,
  loadVoices,
  preferredVoice,
  speakIn,
  setMediaPlaybackState,
  setMediaSession,
  speak,
  speechSupported,
  stopSpeaking,
} from '../speech'
import { FavoriteButton } from './FavoriteButton'
import { Icon } from './Icon'
import { PromptPreview, type PromptPreviewData } from './PromptPreview'
import { WordTriageBubbles, WordTriageToast, type TriageToastData } from './WordTriageBubbles'
import {
  TRIAGE_HOLD_MS,
  TRIAGE_MOUSE_DRAG_PX,
  TRIAGE_TOUCH_SLOP_PX,
  computeTriageLayout,
  hitTestTriage,
  type TriageAction,
  type TriageLayout,
} from '../wordTriage'
import { familyStems, rootCandidates } from '../lemma'
import { familySections, listFamily, type FamilyList, type FamilyStatus } from '../family'
import { buildLexicon, defKey, nameTokens, splitSentences, tokenizeWords, countWords } from '../text'
import { getZhBaseWords, loadZhBaseWords } from '../zhLexicon'
import { getZhPinyin, loadZhPinyin, type ZhPinyinFn } from '../zhPinyin'
import { getZhFreq, loadZhFreq, zhRankInfo } from '../zhFreq'
import { meaningLanguageOf, withArticle } from '../meaningLanguage'
import { extractHanChars, findRelatedWords, getCachedZhChar, saveCachedZhChars } from '../zhChars'
import {
  applyGlossaryTones,
  getZhToneResolver,
  loadZhToneResolver,
  type ZhTone,
  type ZhToneResolver,
} from '../zhTones'
import { storyColorVars } from '../storyColors'
import {
  isSceneHeader,
  looksLikeScript,
  parseSpeakerPrefix,
  speakerColorIndex,
  spokenTextForSentence,
} from '../script'
import { explainAffixes } from '../affixes'
import { useSettings, saveSettings } from '../useSettings'

const PHONE_QUERY = '(max-width: 767px)'

/** Read-aloud speed range and step. 5% a tap: fine enough to find the pace
 *  just past comfortable, which is where listening improves. */
const RATE_MIN = 0.5
const RATE_MAX = 1.5
const RATE_STEP = 0.05

/** The silence after each sentence read aloud: time to take it in before
 *  the next one starts. */
const SENTENCE_PAUSE_MS = 2000

/** Word gap range and step, in ms. */
const WORD_GAP_MAX = 2000
const WORD_GAP_STEP = 100

const WORD_STATUSES: { key: WordStatus; label: string; title: string }[] = [
  {
    key: 'inStudy',
    label: 'In study',
    title: 'A word you’re still working on — in the rotation, scheduled as normal',
  },
  { key: 'known', label: 'Known', title: 'Out of study, counted as a word you know' },
  {
    key: 'ignored',
    label: 'Ignore',
    title: 'Not vocabulary — out of study, and never counted as known',
  },
]

/** One decimal second, the unit the trace is read in. */
function secs(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`
}

/** A token count, short enough to sit on one line next to everything else. */
function tokens(n: number | undefined, what: string): string | null {
  if (!n) return null
  return `${n >= 1000 ? `${(n / 1000).toFixed(1)}k` : n} ${what}`
}

const FONT_SCALE_MIN = 0.8
const FONT_SCALE_MAX = 1.8

/** How many words one glossary top-up request covers. */
const DEFINE_BATCH = 40

const CHAPTER_PRESETS = [1, 5, 10, 15] as const

export interface InitialStoryDraft {
  kind: StoryKind
  topic?: string
  targetWords?: string[]
}

interface Props {
  deckId: number
  /** Deep link: open this saved story (at its reading marker) on mount. */
  initialStoryId?: number
  /** Pre-filled creation form seed (e.g. from "Suggest cards" → "Read dialogue"). */
  initialDraft?: InitialStoryDraft
  onDraftConsumed?: () => void
  onExit: () => void
}

interface Definition {
  word: string
  meaning: string
  isNew: boolean
  /** The base word this one is built on (e.g. "makanya" → "makan"), either from
   *  the glossary or — when the surface word isn't in the deck but its root is —
   *  from the deck card the meaning was borrowed from. */
  root?: string
  /** What the root means on its own. */
  rootMeaning?: string
  /** The root is a card in the deck, so the meaning shown is that card's. */
  rootInDeck?: boolean
  /** 1–2 mnemonic emoji for the word. */
  emoji?: string
  /** Frequency band, 1 (top 500) to 5 (rare) — see `FREQ_BANDS`. */
  band?: number
  /** Definition being fetched on demand (word absent from this story's glossary). */
  loading?: boolean
  /** The on-demand lookup failed. */
  failed?: boolean
  /** Romanization (non-Latin scripts). */
  roman?: string
  /** The word is a character's personal name. */
  isName?: boolean
  /** The sentence in which the word was tapped (for instant sentence translation/nuance). */
  sentence?: string
}

/** A plan line's title — the part before its colon (see `planCourse`). */
function planTitle(line: string): string {
  const i = line.indexOf(':')
  return i > 0 && i < 60 ? line.slice(0, i).trim() : line
}

function ToneMark({ tone }: { tone: ZhTone }) {
  return (
    <svg className="zh-tone" viewBox="0 0 12 6" aria-hidden="true">
      {tone === 1 && <line x1="2" y1="3" x2="10" y2="3" />}
      {tone === 2 && <line x1="2.5" y1="5" x2="9.5" y2="1" />}
      {tone === 3 && <polyline points="2,1.5 6,5 10,1.5" />}
      {tone === 4 && <line x1="2.5" y1="1" x2="9.5" y2="5" />}
      {tone === 5 && <circle cx="6" cy="3" r="0.95" className="zh-tone-dot" />}
    </svg>
  )
}

function renderTonedWord(text: string, tones: (ZhTone | null)[] | undefined) {
  if (!tones || tones.every((t) => t == null)) return text
  return Array.from(text).map((ch, idx) => {
    const t = tones[idx]
    if (!t) return ch
    return (
      <span key={idx} className="zh-char">
        <ToneMark tone={t} />
        {ch}
      </span>
    )
  })
}

export function StoryPage({ deckId, initialStoryId, initialDraft, onDraftConsumed, onExit }: Props) {
  const [topic, setTopic] = useState('')
  const [pasteTitle, setPasteTitle] = useState('')
  const [pasteText, setPasteText] = useState('')
  // Invent a story, explain a real topic, write a dialogue, or read pasted text (see `StoryKind`).
  // Only picked for a new thread; a continuation is whatever its thread is.
  const [kind, setKind] = useState<StoryKind>('story')
  const [vocabLevel, setVocabLevel] = useState<VocabLevel>(DEFAULT_VOCAB_LEVEL)
  const [dialogueLevel, setDialogueLevel] = useState<DialogueLevel>('colloquial')
  const [dialogueLength, setDialogueLength] = useState(400)
  const [dialogueWords, setDialogueWords] = useState<string[]>([])
  const [dialogueWordInput, setDialogueWordInput] = useState('')
  // 'all' — draw on every word in the deck; 'learning' — only words not yet
  // marked known (the ones you haven't learnt yet).
  const [loading, setLoading] = useState(false)
  /** Ids being annotated right now, so a story opened twice isn't annotated
   *  twice. A ref, not state: it guards a call, it doesn't paint anything. */
  const annotating = useRef(new Set<number>())
  const [annotatingId, setAnnotatingId] = useState<number | null>(null)

  /** Which generation pass is running, so the wait has a visible reason
   *  rather than just a spinner that won't stop. */
  // The passes of the generation under way, with what each one cost. Kept after
  // it finishes (and after it fails) so the last run can still be read.
  const [steps, setSteps] = useState<StoryStep[]>([])
  // Ticks while a pass is in flight so its elapsed time counts up on screen.
  const [now, setNow] = useState(() => Date.now())
  const [error, setError] = useState('')

  // Only ticks while a generation is running — a story takes long enough that a
  // frozen number reads as a hang.
  useEffect(() => {
    if (!loading) return
    const id = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(id)
  }, [loading])

  const [story, setStory] = useState<SavedStory | null>(null)
  const [showTranslation, setShowTranslation] = useState(false)
  const [openParas, setOpenParas] = useState<Set<number>>(() => new Set())
  const [selected, setSelected] = useState<Definition | null>(null)
  // One-handed pop-up (see `storyThumb`): its extras can fold away behind
  // "More". Each word opens with them showing.
  const [sheetMore, setSheetMore] = useState(true)
  useEffect(() => setSheetMore(true), [selected?.word])
  // Swipeable single-character sub-page inside the Chinese dictionary pop-up
  // (`0` = full word, `1..N` = unique Han characters in order).
  const [sheetPage, setSheetPage] = useState(0)
  const [charInfoVer, setCharInfoVer] = useState(0)
  const [charBusy, setCharBusy] = useState(false)
  const [charError, setCharError] = useState('')
  const sheetTouchRef = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    setSheetPage(0)
    setCharError('')
  }, [selected?.word])
  // Phone-sized: the width the rest of the app already lays out as mobile.
  const [isPhone, setIsPhone] = useState(() => window.matchMedia(PHONE_QUERY).matches)
  useEffect(() => {
    const mq = window.matchMedia(PHONE_QUERY)
    const on = () => setIsPhone(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  // Story being continued — the generate form runs in "next part" mode.
  const [continuing, setContinuing] = useState<SavedStory | null>(null)
  // Optional reader steer for how a continuation should go.
  const [direction, setDirection] = useState('')
  // Read-aloud state. The play loop reads live rate/voice through refs and an
  // incremented run id cancels a superseded loop.
  const [reading, setReading] = useState(false)
  const [activeSentence, setActiveSentence] = useState<number | null>(null)
  // "Mark mode": the next word tapped becomes the reading marker instead of
  // showing its definition.
  const [marking, setMarking] = useState(false)
  const runRef = useRef(0)
  // Stops the background speech keep-alive timer (podcast playback).
  const keepAliveRef = useRef<(() => void) | null>(null)
  // Releases the silent-audio hold that keeps screen-off playback alive.
  const audioFocusRef = useRef<(() => void) | null>(null)
  const rateRef = useRef(0.9)
  const wordGapRef = useRef(0)
  const sentenceRefs = useRef<(HTMLSpanElement | null)[]>([])
  const bookmarkWordRef = useRef<HTMLElement | null>(null)
  // Scroll-through-the-story progress, shown in the (collapsible) read bar.
  const storyBodyRef = useRef<HTMLDivElement | null>(null)
  const [progress, setProgress] = useState(0)

  // Glossary top-up progress, as `done/total`; null when idle.
  const [filling, setFilling] = useState<[number, number] | null>(null)
  const [fillError, setFillError] = useState('')

  // Deck words at the moment the story was opened — keeps the "new words" chip
  // list stable while words are added (added ones show a ✓ instead of vanishing).
  const [baselineKeys, setBaselineKeys] = useState<Set<string>>(new Set())
  // Each deck word's status when the story was opened, so the end of the
  // story can list what the reader marked known or put into study while
  // reading it.
  const [baselineStatus, setBaselineStatus] = useState<Map<string, WordStatus>>(new Map())
  // Pre-Chapter-1 pitch preview state for V2 Novels / Short Stories.
  const [pitchBlueprint, setPitchBlueprint] = useState<NovelBlueprint | null>(null)
  const [pitchFeedback, setPitchFeedback] = useState('')
  // Inline editorial nudge at the end of a novel chapter.
  const [nudge, setNudge] = useState('')
  const [inInput, setInInput] = useState(false)
  // Per-sentence translation + nuance state inside the word pop-up.
  const [sentenceNoteOpen, setSentenceNoteOpen] = useState(false)
  const [sentenceNoteBusy, setSentenceNoteBusy] = useState(false)
  const [sentenceNoteError, setSentenceNoteError] = useState('')
  useEffect(() => {
    setSentenceNoteOpen(false)
    setSentenceNoteBusy(false)
    setSentenceNoteError('')
  }, [selected?.word, selected?.sentence])
  // Background next-chapter pre-generation state (separate from foreground `loading`).
  const preparingRef = useRef(new Set<number>())
  const [prep, setPrep] = useState<{
    rootId: number
    chapterNumber: number
    label: string
    error?: string
  } | null>(null)
  // Auto-saved scroll position guards.
  const autoScrollGuardRef = useRef(0)
  const lastAutoPosRef = useRef<number | undefined>(undefined)
  // The prompt preview: what the writer/architect/director would be told.
  const [preview, setPreview] = useState<{
    data: PromptPreviewData
    reroll?: () => void
  } | null>(null)
  // Press-and-drag radial triage bubbles around a word.
  const [triage, setTriage] = useState<{
    tok: string
    display: string
    key: string
    wordIdx: number
    sentence?: string
    layout: TriageLayout
    activeAction: TriageAction | null
  } | null>(null)
  const [triageToast, setTriageToast] = useState<TriageToastData | null>(null)
  const triageUndoRef = useRef<(() => Promise<void>) | null>(null)
  const triageToastTimerRef = useRef(0)
  const triageCleanupRef = useRef<(() => void) | null>(null)
  const suppressClickUntilRef = useRef(0)
  useEffect(() => {
    return () => {
      triageCleanupRef.current?.()
      if (triageToastTimerRef.current) clearTimeout(triageToastTimerRef.current)
    }
  }, [])
  useEffect(() => {
    triageCleanupRef.current?.()
    setTriage(null)
  }, [story?.id])

  const settings = useSettings()
  const length = settings.storyLength ?? 2000
  const chapters = settings.storyChapters ?? 5
  const vibe: NovelVibe = settings.storyVibe ?? 'auto'
  const format: StoryFormat = settings.storyFormat ?? 'script'
  // Remembered across stories; read live by the play loop, so a change takes
  // effect from the next sentence.
  const rate = settings.storyRate ?? 0.9
  rateRef.current = rate
  const wordGap = settings.storyWordGap ?? 0
  wordGapRef.current = wordGap
  function changeWordGap(delta: number) {
    saveSettings({ storyWordGap: Math.min(WORD_GAP_MAX, Math.max(0, wordGap + delta)) })
  }
  function changeRate(delta: number) {
    const next = Math.round(Math.min(RATE_MAX, Math.max(RATE_MIN, rate + delta)) * 100) / 100
    saveSettings({ storyRate: next })
  }
  const { deck, cards, langCode } = useDeck(deckId)
  /** What this deck's meanings and translations are written in. */
  const native = meaningLanguageOf(deck)
  const savedStories = useLiveQuery(
    () => db.stories.where('deckId').equals(deckId).reverse().sortBy('createdAt'),
    [deckId],
  )
  const reviews = useLiveQuery(() => db.reviews.where('deckId').equals(deckId).toArray(), [deckId])

  // Words this deck keeps failing on — handed to the writer so they carry the
  // plot instead of only ever being met on a flashcard.
  const focusWords = useMemo(
    () => leeches(cards ?? [], reviews ?? [], 6).map((l) => l.card.word),
    [cards, reviews],
  )


  // The common-words list (Indonesian only, and a large file, so it loads
  // behind the page). Without it stories are written as before.
  const [commonList, setCommonList] = useState<CommonList | null>(null)
  useEffect(() => {
    if (langCode !== 'id') return
    let live = true
    import('../data/common-words-id.json')
      .then((m) => live && setCommonList(m.default as unknown as CommonList))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [langCode])
  const [zhBaseWords, setZhBaseWords] = useState<Set<string> | null>(() => getZhBaseWords())
  useEffect(() => {
    if (langCode !== 'zh' || zhBaseWords) return
    let live = true
    void loadZhBaseWords().then((w) => {
      if (live) setZhBaseWords(w)
    })
    return () => {
      live = false
    }
  }, [langCode, zhBaseWords])
  const [zhPinyin, setZhPinyin] = useState<ZhPinyinFn | null>(() => getZhPinyin())
  useEffect(() => {
    if (langCode !== 'zh' || zhPinyin) return
    let live = true
    void loadZhPinyin().then((fn) => {
      if (live) setZhPinyin(() => fn)
    })
    return () => {
      live = false
    }
  }, [langCode, zhPinyin])
  const [zhFreq, setZhFreq] = useState<Map<string, number> | null>(() => getZhFreq())
  useEffect(() => {
    if (langCode !== 'zh' || zhFreq) return
    let live = true
    void loadZhFreq().then((map) => {
      if (live) setZhFreq(map)
    })
    return () => {
      live = false
    }
  }, [langCode, zhFreq])
  const showToneMarks = langCode === 'zh' && settings.storyToneMarks
  const [zhToneResolver, setZhToneResolver] = useState<ZhToneResolver | null>(() =>
    getZhToneResolver(),
  )
  useEffect(() => {
    if (!showToneMarks || zhToneResolver) return
    let live = true
    void loadZhToneResolver().then((fn) => {
      if (live) setZhToneResolver(() => fn)
    })
    return () => {
      live = false
    }
  }, [showToneMarks, zhToneResolver])
  const romanFor = useCallback(
    (word: string, roman?: string): string | undefined => {
      const explicit = roman?.trim()
      if (explicit) return explicit
      if (langCode !== 'zh' || !zhPinyin) return undefined
      const clean = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
      return clean ? zhPinyin(clean) : undefined
    },
    [langCode, zhPinyin],
  )
  const commonEntries = useMemo(() => (commonList ? entriesOf(commonList) : []), [commonList])
  const commonIndex = useMemo(() => rankIndex(commonEntries), [commonEntries])
  // The word families that go with the list — each root's counted forms with
  // their meanings — loaded behind the page like the list. Kept as a promise
  // too, so a family opened before the file arrives waits for it rather than
  // asking the model for what the file already says.
  const familyListLoad = useMemo(
    () =>
      langCode === 'id'
        ? import('../data/word-families-id.json')
            .then((m) => m.default as unknown as FamilyList)
            .catch(() => null)
        : null,
    [langCode],
  )
  const [familyList, setFamilyList] = useState<FamilyList | null>(null)
  useEffect(() => {
    setFamilyList(null)
    let live = true
    void familyListLoad?.then((l) => live && setFamilyList(l))
    return () => {
      live = false
    }
  }, [familyListLoad])

  // Cards keyed by defKey(word) — for resolving a tapped word to its card.
  const cardByKey = useMemo(() => {
    const map = new Map<string, Card>()
    for (const c of cards ?? []) map.set(defKey(c.word), c)
    return map
  }, [cards])

  // Words already in the deck (known or learning alike). Highlighting is decided
  // against this set.
  const deckKeys = useMemo(() => new Set((cards ?? []).map((c) => defKey(c.word))), [cards])

  // Resolve a surface-word key to the deck word it belongs to: the word itself
  // if it's a card, otherwise a morphological root that is (e.g. Indonesian
  // "menjawab" → "jawab"). Returns null when nothing in the bank matches.
  // Memoised with a cache since it runs per token during render.
  const resolveDeckKey = useMemo(() => {
    const cache = new Map<string, string | null>()
    return (key: string): string | null => {
      if (!key) return null
      const cached = cache.get(key)
      if (cached !== undefined) return cached
      let hit: string | null = deckKeys.has(key) ? key : null
      if (hit === null) {
        for (const c of rootCandidates(key, langCode)) {
          if (deckKeys.has(c)) {
            hit = c
            break
          }
        }
      }
      cache.set(key, hit)
      return hit
    }
  }, [deckKeys, langCode])

  // A word is "new" (highlighted) when it is real definable vocabulary (never
  // numbers or prices/quantities) and neither it nor its root is in the deck.
  const isNewWord = (key: string) => !!key && definable(key, langCode) && !resolveDeckKey(key)

  // Deck words still in the study rotation. These get their own colour in the
  // text: seeing which words you're mid-way through learning is the whole
  // reason to read a story built from your own bank. Known and ignored words
  // are deliberately excluded — they read as ordinary prose.
  const inStudyKeys = useMemo(
    () => new Set((cards ?? []).filter(inRotation).map((c) => defKey(c.word))),
    [cards],
  )

  // The word bank proper: everything you're carrying as vocabulary, known and
  // unknown alike. Ignored words sit in the deck only to stop stories flagging
  // them, so they're no part of it. This is the denominator for coverage.
  const bankKeys = useMemo(
    () => new Set((cards ?? []).filter((c) => !c.ignored).map((c) => defKey(c.word))),
    [cards],
  )
  const isInStudy = (key: string) => {
    const deckKey = resolveDeckKey(key)
    return deckKey !== null && inStudyKeys.has(deckKey)
  }

  // When the reader last tapped each word of this deck — the signal that a
  // word had NOT stuck, and the thing that brings its colour back.
  const taps = useLiveQuery(
    () => db.wordTaps.where('deckId').equals(deckId).toArray(),
    [deckId],
  )
  const lastTapAt = useMemo(() => {
    const map = new Map<string, number>()
    for (const t of taps ?? []) map.set(t.key, t.lastAt)
    return map
  }, [taps])
  const tapCount = useMemo(() => {
    const map = new Map<string, number>()
    for (const t of taps ?? []) map.set(t.key, t.count)
    return map
  }, [taps])

  // Mnemonics the reader has asked for in this deck, one per word.
  const mnemonics = useLiveQuery(
    () => db.mnemonics.where('deckId').equals(deckId).toArray(),
    [deckId],
  )
  const mnemonicFor = useMemo(() => {
    const map = new Map<string, { keyword: string; text: string }>()
    for (const m of mnemonics ?? []) map.set(m.key, { keyword: m.keyword, text: m.text })
    return map
  }, [mnemonics])
  const [mnemonicBusy, setMnemonicBusy] = useState<string | null>(null)
  const [mnemonicError, setMnemonicError] = useState('')

  // Word families asked of the model, one per root per deck (see
  // `WordFamily`) — only for roots the common-words list does not reach, or
  // in other languages. The list's own families come first (`listedFamily`).
  const families = useLiveQuery(
    () => db.families.where('deckId').equals(deckId).toArray(),
    [deckId],
  )
  const familyByRoot = useMemo(
    () => new Map((families ?? []).map((f) => [f.root, f])),
    [families],
  )
  // The root whose family panel is open over the pop-up, and the row in it
  // showing its example.
  const [familyRoot, setFamilyRoot] = useState<string | null>(null)
  const [familyRow, setFamilyRow] = useState<string | null>(null)
  const [familyBusy, setFamilyBusy] = useState<string | null>(null)
  const [familyError, setFamilyError] = useState('')
  useEffect(() => setFamilyRoot(null), [selected?.word])

  const loadCharInfo = useCallback(async (word: string, chars: string[], sentence?: string) => {
    if (!deck) return
    const missing = chars.filter((ch) => !getCachedZhChar(ch, native))
    if (missing.length === 0) return
    setCharBusy(true)
    setCharError('')
    try {
      const map = await defineZhCharacters({ deck, word, chars: missing, sentence })
      saveCachedZhChars(map, native)
      setCharInfoVer((v) => v + 1)
    } catch (e) {
      setCharError(e instanceof Error ? e.message : 'Could not load character breakdown.')
    } finally {
      setCharBusy(false)
    }
  }, [deck, native])

  useEffect(() => {
    if (langCode !== 'zh' || !selected || selected.loading || selected.failed || sheetPage <= 0) {
      return
    }
    const chars = extractHanChars(selected.word)
    if (chars.some((ch) => !getCachedZhChar(ch, native))) {
      void loadCharInfo(selected.word, chars, selected.sentence)
    }
  }, [langCode, selected, sheetPage, loadCharInfo, native])

  useEffect(() => {
    if (!selected || familyRoot || langCode !== 'zh') return
    const chars = extractHanChars(selected.word)
    if (chars.length === 0) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') setSheetPage((p) => Math.min(chars.length, p + 1))
      else if (e.key === 'ArrowLeft') setSheetPage((p) => Math.max(0, p - 1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected, familyRoot, langCode])

  // Daily reading log — ticks only while reading target-language prose;
  // automatically suspends on translation, word family, mnemonic, generation, or note input.
  const viewingMnemonic = !!(
    selected &&
    (mnemonicBusy !== null || mnemonicFor.has(defKey(selected.word)))
  )
  const readingSuspended =
    showTranslation ||
    familyRoot !== null ||
    viewingMnemonic ||
    sentenceNoteOpen ||
    sentenceNoteBusy ||
    loading ||
    inInput
  const timer = useReadingTimer(!!story, {
    deckId,
    readingAloud: reading,
    suspended: readingSuspended,
  })

  /** A root's family from the common-words list: its entry's meaning and
   *  the counted forms built on it, or null when the list doesn't hold the
   *  root. A listed root with no other common forms is an empty family, not
   *  a reason to ask the model for one. */
  function listedFamily(root: string, list = familyList) {
    const entry = list ? commonIndex.get(root) : undefined
    if (!list || !entry) return null
    return { rootMeaning: entry.meaning, forms: listFamily(list, entry.word, langCode) }
  }

  /** Open the family panel for a root. The list's family when it has one;
   *  otherwise one asked of the model, once, and kept. */
  async function openFamily(root: string, meaning?: string) {
    setFamilyRoot(root)
    setFamilyRow(null)
    setFamilyError('')
    if (familyByRoot.has(root)) return
    if (familyListLoad && listedFamily(root, await familyListLoad)) return
    setFamilyBusy(root)
    try {
      const f = await generateFamily({ deck: deck!, root, meaning })
      if (f.forms.length === 0) throw new Error('No family came back — try again.')
      await db.families.put({
        deckId,
        root,
        rootMeaning: f.rootMeaning,
        forms: f.forms,
        createdAt: Date.now(),
      })
    } catch (e) {
      setFamilyError(e instanceof Error ? e.message : 'Could not look up the family.')
    } finally {
      setFamilyBusy(null)
    }
  }

  /** Make and keep a mnemonic for the tapped word. */
  async function makeMnemonic(word: string, meaning: string, roman?: string) {
    const key = defKey(word)
    setMnemonicBusy(key)
    setMnemonicError('')
    try {
      const m = await generateMnemonic({ deck: deck!, word, meaning, roman })
      if (!m.mnemonic) throw new Error('Nothing came back — try again.')
      await db.mnemonics.put({
        deckId,
        key,
        word,
        keyword: m.keyword,
        text: m.mnemonic,
        createdAt: Date.now(),
      })
    } catch (e) {
      setMnemonicError(e instanceof Error ? e.message : 'Could not make a mnemonic.')
    } finally {
      setMnemonicBusy(null)
    }
  }

  // How many stories each word has been read in, worked out from the stories
  // themselves. The open story is left out: its words are being met now and
  // must not count towards their own colour.
  const encounters = useMemo(
    () => encounterStats(savedStories ?? [], langCode, story?.id),
    [savedStories, langCode, story?.id],
  )

  // Stories the word has been read in without a tap since — zero means the
  // reader has never got past it unaided. Decides whether a new word still
  // gets its micro-gloss.
  const fadeFor = (key: string) => fadeLevel(encounters.get(key), lastTapAt.get(key))

  // The mnemonic to show in front of a word in the text. The glossary entry
  // first (it was written for this word in this sentence), then the deck card
  // an inflected form belongs to — "menjawab" borrows the picture on "jawab",
  // which is the whole point of a picture: it belongs to the root idea, not to
  // one surface form. Absent for anything no emoji really depicts.
  const emojiFor = (key: string): string | undefined => {
    const own = defs.get(key)?.emoji
    if (own) return own
    const deckKey = resolveDeckKey(key)
    return deckKey ? cardByKey.get(deckKey)?.emoji : undefined
  }

  // Character names — kept whole for spaceless scripts ("小陈" never splits
  // into "小" + "陈") and tokenized per word for spaced scripts.
  const nameKeys = useMemo(
    () => nameTokens(story?.characterNames, langCode),
    [story?.characterNames, langCode],
  )

  const storyLexicon = useMemo(
    () =>
      langCode === 'zh'
        ? buildLexicon({
            names: story?.characterNames,
            glossary: (story?.glossary ?? []).map((g) => g.word),
            deck: (cards ?? []).map((c) => c.word),
            base: zhBaseWords,
          })
        : undefined,
    [langCode, story?.characterNames, story?.glossary, cards, zhBaseWords],
  )

  // Tap-to-define lookup: glossary from the model, plus the word bank as fallback.
  const defs = useMemo(() => {
    const map = new Map<string, Definition>()
    for (const c of cards ?? []) {
      map.set(defKey(c.word), {
        word: c.word,
        meaning: c.meaning,
        isNew: false,
        roman: romanFor(c.word, c.roman),
        emoji: c.emoji,
      })
    }
    for (const g of story?.glossary ?? []) {
      const key = defKey(g.word)
      const isName = nameKeys.has(key)
      // A deck card for the same word carries the emoji the learner already
      // studies it by — keep that one rather than the glossary's second guess.
      const card = cardByKey.get(key)
      map.set(key, {
        word: g.word,
        meaning: g.meaning,
        isNew: !isName && isNewWord(key),
        roman: romanFor(g.word, g.roman?.trim() || card?.roman),
        emoji: card?.emoji ?? g.emoji,
        root: g.root,
        rootMeaning: g.rootMeaning,
        band: bandOf(g.band),
        isName,
      })
    }
    return map
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cards, cardByKey, story, deckKeys, resolveDeckKey, nameKeys, romanFor, langCode])

  // New words past the common-words list — neither the word nor its root
  // among the 4,000 commonest — are coloured apart (see `StoryColors.rare`):
  // too rare to be worth stopping for, so the reader leaves them to the
  // translation. The root is the glossary's, the same one the word pop-up
  // ranks by, so the colour and the pop-up's "4,000+" always agree. Nothing
  // is rare until the list has loaded, or in a language without one.
  const isRareWord = useMemo(() => {
    const cache = new Map<string, boolean>()
    return (tok: string, key: string): boolean => {
      if (commonEntries.length === 0) return false
      const hit = cache.get(key)
      if (hit !== undefined) return hit
      const rare = !rankOf(commonIndex, tok, langCode, defs.get(key)?.root)
      cache.set(key, rare)
      return rare
    }
  }, [commonEntries, commonIndex, langCode, defs])

  const storyRoot = story
    ? story.parentId
      ? savedStories?.find((s) => s.id === story.parentId)
      : story
    : undefined
  const isScriptView =
    !!story &&
    (story.kind === 'dialogue' ||
      storyRoot?.novel?.format === 'script' ||
      looksLikeScript(story.story))

  // Sentences grouped by paragraph so each paragraph can toggle its own English peek
  // while keeping `sentences` as the flat read-aloud / bookmark unit.
  const { sentences, paraGroups, transParas } = useMemo(() => {
    if (!story) {
      return {
        sentences: [] as string[],
        paraGroups: [] as {
          paraIdx: number
          sentenceIndices: number[]
          isScene: boolean
          speakerPrefixLen: number
          speakerColor: number | null
        }[],
        transParas: [] as string[],
      }
    }
    const rawParas = story.story
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter(Boolean)
    const paras = rawParas.length > 0 ? rawParas : [story.story]
    const allSentences: string[] = []
    const groups: {
      paraIdx: number
      sentenceIndices: number[]
      isScene: boolean
      speakerPrefixLen: number
      speakerColor: number | null
    }[] = []
    for (const [paraIdx, para] of paras.entries()) {
      const isScene = isScriptView && isSceneHeader(para)
      const speakerInfo = isScriptView && !isScene ? parseSpeakerPrefix(para) : null
      const parts = splitSentences(para, langCode)
      const list = parts.length > 0 ? parts : [para]
      const sentenceIndices: number[] = []
      for (const s of list) {
        sentenceIndices.push(allSentences.length)
        allSentences.push(s)
      }
      groups.push({
        paraIdx,
        sentenceIndices,
        isScene,
        speakerPrefixLen: speakerInfo?.prefixLen ?? 0,
        speakerColor: speakerInfo ? speakerColorIndex(speakerInfo.speaker) : null,
      })
    }
    const tParas = (story.translation ?? '')
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter(Boolean)
    return { sentences: allSentences, paraGroups: groups, transParas: tParas }
  }, [story, langCode, isScriptView])
  const hasAlignedParas = paraGroups.length > 0 && transParas.length === paraGroups.length
  function toggleParaEn(paraIdx: number) {
    setOpenParas((prev) => {
      const next = new Set(prev)
      if (next.has(paraIdx)) next.delete(paraIdx)
      else next.add(paraIdx)
      return next
    })
  }

  // Tokenize into sentences → chunks, numbering each word with a story-global
  // index (the bookmark unit) and recording which sentence each word is in.
  // Also flag tokens inside quotation marks so dialogue can be italicised.
  const layout = useMemo(() => {
    let w = -1
    let inQuote = false // running quote-mark parity across the whole story
    const QUOTE = /["“”„‟«»]/g
    const wordToSentence: number[] = []
    const rows = sentences.map((s, si) =>
      tokenizeWords(s, langCode, storyLexicon).map((tok) => {
        const before = inQuote
        const marks = tok.match(QUOTE)
        if (marks) for (let k = 0; k < marks.length; k++) inQuote = !inQuote
        const quoted = before || !!marks
        if (!defKey(tok)) return { tok, wordIdx: -1, quoted }
        w++
        wordToSentence[w] = si
        return { tok, wordIdx: w, quoted }
      }),
    )
    return { rows, wordToSentence, wordCount: w + 1 }
  }, [sentences, langCode, storyLexicon])

  const glossaryRomanByKey = useMemo(() => {
    const map = new Map<string, string>()
    for (const g of story?.glossary ?? []) {
      const k = defKey(g.word)
      const r = g.roman?.trim()
      if (k && r && !map.has(k)) map.set(k, r)
    }
    return map
  }, [story?.glossary])

  const sentenceTones = useMemo(
    () => (showToneMarks && zhToneResolver ? sentences.map((s) => zhToneResolver(s)) : null),
    [showToneMarks, zhToneResolver, sentences],
  )

  // The first appearance of each word in the story, by word index — where the
  // micro-gloss goes. Only the FIRST: the first meeting is the one worth
  // anchoring for free, and every one after it should ask to be remembered.
  const glossMode: StoryGloss =
    settings.storyGloss === true ? 'first' : settings.storyGloss === false ? 'off' : settings.storyGloss
  const firstAt = useMemo(() => {
    const map = new Map<string, number>()
    for (const row of layout.rows)
      for (const t of row) {
        if (t.wordIdx < 0) continue
        const k = defKey(t.tok)
        if (!map.has(k)) map.set(k, t.wordIdx)
      }
    return map
  }, [layout])
  // Occurrences of each word in the open story, for the pop-up.
  const storyCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const row of layout.rows)
      for (const t of row) {
        if (t.wordIdx < 0) continue
        const k = defKey(t.tok)
        map.set(k, (map.get(k) ?? 0) + 1)
      }
    return map
  }, [layout])
  // Each deck word with the stems it shares with its family (see
  // `familyStems`), worked out once per deck rather than per tap.
  const familyIndex = useMemo(
    () =>
      (cards ?? [])
        .filter((c) => !c.ignored)
        .map((c) => {
          const key = defKey(c.word)
          return { card: c, key, stems: familyStems(key, langCode) }
        }),
    [cards, langCode],
  )
  // Read by the scroll handler, which is bound once per story.
  const wordCountRef = useRef(0)
  wordCountRef.current = layout.wordCount
  const layoutRef = useRef(layout)
  layoutRef.current = layout

  const canRead = speechSupported && !!story

  // Stop audio (and drop the lock-screen controls) when leaving the page.
  useEffect(
    () => () => {
      runRef.current++
      stopSpeaking()
      releaseBackgroundAudio()
      clearMediaSession()
    },
    [],
  )

  useEffect(() => {
    // Credit whatever was read in the story being left, then hand the word
    // counters over to the new one.
    timer.adopt(story ?? null)
    // A new story (or list view) cancels any in-progress reading, exits mark
    // mode, and lands on the sentence holding the saved marker word, if any.
    runRef.current++
    stopSpeaking()
    setReading(false)
    setMarking(false)
    const b = story?.bookmark
    const resumeWord = b ?? story?.autoPosition
    lastAutoPosRef.current = story?.autoPosition
    setActiveSentence(resumeWord != null ? (layout.wordToSentence[resumeWord] ?? null) : null)
    if (resumeWord != null) {
      autoScrollGuardRef.current = Date.now() + 700
      requestAnimationFrame(() => {
        if (b != null) {
          bookmarkWordRef.current?.scrollIntoView({ block: 'center', behavior: 'auto' })
        } else {
          const si = layout.wordToSentence[resumeWord]
          if (si != null) sentenceRefs.current[si]?.scrollIntoView({ block: 'start', behavior: 'auto' })
        }
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [story?.id])
  useEffect(() => {
    if (activeSentence == null) return
    sentenceRefs.current[activeSentence]?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [activeSentence])

  // Reading progress = how much of the story text has scrolled past the bottom
  // of the viewport. A story shorter than one screen counts as fully shown.
  const storyId = story?.id
  const wordsSeenRef = timer.seen
  useEffect(() => {
    if (storyId == null) return
    let frame = 0
    let saveTimer = 0
    const scheduleAutoPosition = () => {
      if (Date.now() <= autoScrollGuardRef.current) return
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = window.setTimeout(() => {
        if (Date.now() <= autoScrollGuardRef.current) return
        const si = sentenceRefs.current.findIndex((sEl) => {
          if (!sEl) return false
          return sEl.getBoundingClientRect().bottom > 84
        })
        if (si < 0) return
        const firstWord = layoutRef.current.rows[si]?.find((t) => t.wordIdx >= 0)?.wordIdx
        if (firstWord != null && firstWord > 0 && firstWord !== lastAutoPosRef.current) {
          lastAutoPosRef.current = firstWord
          void db.stories.update(storyId, { autoPosition: firstWord })
        }
      }, 1500)
    }
    const measure = () => {
      frame = 0
      const el = storyBodyRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      if (rect.height <= 0) return
      const seen = window.innerHeight - rect.top
      const frac = Math.min(1, Math.max(0, seen / rect.height))
      setProgress(frac)
      wordsSeenRef.current = Math.max(wordsSeenRef.current, Math.round(frac * wordCountRef.current))
      scheduleAutoPosition()
    }
    const onScroll = () => {
      if (frame === 0) frame = requestAnimationFrame(measure)
    }
    measure()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      if (saveTimer) clearTimeout(saveTimer)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
    }
  }, [storyId, wordsSeenRef])

  // Deep link (homepage "continue reading"): open the requested story once the
  // data is in. Guarded so closing the story afterwards doesn't reopen it.
  const autoOpenedRef = useRef<number | null>(null)
  useEffect(() => {
    if (initialStoryId == null || autoOpenedRef.current === initialStoryId) return
    if (!savedStories || !cards) return
    const s = savedStories.find((x) => x.id === initialStoryId)
    if (s) {
      autoOpenedRef.current = initialStoryId
      openStory(s)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialStoryId, savedStories, cards])

  useEffect(() => {
    if (!initialDraft) return
    setStory(null)
    setContinuing(null)
    setPitchBlueprint(null)
    setError('')
    setSteps([])
    setKind(initialDraft.kind)
    setTopic(initialDraft.topic ?? '')
    setDialogueWords(initialDraft.targetWords ?? [])
    setDialogueWordInput('')
    onDraftConsumed?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialDraft])

  // Saved stories grouped into threads: each root (or orphan) followed by its
  // continuation parts in reading order. Threads sorted by newest activity.
  const threads = useMemo(() => {
    const all = savedStories ?? []
    const roots = all.filter((s) => !s.parentId || !all.some((r) => r.id === s.parentId))
    const groups = roots.map((root) => ({
      root,
      parts: all
        .filter((s) => s.parentId === root.id)
        .sort((a, b) => a.createdAt - b.createdAt),
    }))
    const latest = (g: (typeof groups)[number]) =>
      Math.max(g.root.createdAt, ...g.parts.map((p) => p.createdAt))
    return groups.sort((a, b) => latest(b) - latest(a))
  }, [savedStories])

  // Words a tap couldn't answer from the story's glossary or the deck — the
  // ones that would need the network mid-read. Counted for the open story, and
  // across every saved story so a whole deck can be made offline-ready at once.
  const missing = useMemo(
    () => (story ? missingDefinitions(story, cards ?? [], langCode) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [story, cards, langCode, zhBaseWords],
  )
  const missingAll = useMemo(
    () =>
      (savedStories ?? []).reduce(
        (n, s) => n + missingDefinitions(s, cards ?? [], langCode).length,
        0,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [savedStories, cards, langCode, zhBaseWords],
  )

  if (!deck || !cards) return null

  // The pool the writer can draw on — ignored words are not vocabulary.
  const bankSize = cards.filter((c) => !c.ignored).length


  /** Compute spaced-recurrence and unmet-common word pools from reading history. */
  function wordPools(runRegister: StoryRegister) {
    const allStats = encounterStats(savedStories ?? [], langCode)
    const allNames = new Set<string>()
    for (const s of savedStories ?? [])
      for (const k of nameTokens(s.characterNames, langCode)) allNames.add(k)
    const contentKeys = new Set<string>()
    for (const s of savedStories ?? [])
      for (const g of s.glossary ?? []) if (g.isNew) contentKeys.add(defKey(g.word))
    const recurWords = dueForRecurrence(
      allStats,
      (savedStories ?? []).map((s) => s.createdAt),
      (k) => !allNames.has(k) && contentKeys.has(k) && (isNewWord(k) || isInStudy(k)),
    )
    const commonWords =
      commonEntries.length > 0
        ? unmetCommon(
            commonEntries,
            commonStatuses(commonEntries, cards ?? [], langCode),
            (k) => allStats.has(k) || allNames.has(k),
            { skip: (w) => unsuitableForStory(w, deck!.language, runRegister) },
          )
        : []
    return { recurWords, commonWords }
  }

  function recentHistory() {
    const recent = (savedStories ?? []).slice(0, 8)
    const avoidThemes = recent.map(
      (s) =>
        s.novel?.bookTitle ||
        (s.summary && clipWords(s.summary, 22)) ||
        s.premise ||
        (s.topic ? `${s.title} (${s.topic})` : s.title),
    )
    const avoidNames = [
      ...new Set(recent.flatMap((s) => s.characterNames ?? [])),
    ].slice(0, 24)
    return { avoidThemes, avoidNames }
  }

  function learnInputs() {
    const from = continuing
    const steer = direction.trim()
    let thread: SavedStory[] = []
    if (from) {
      const rootId = from.parentId ?? from.id
      thread = (savedStories ?? [])
        .filter((s) => s.id === rootId || s.parentId === rootId)
        .sort((a, b) => a.createdAt - b.createdAt)
    }
    const threadRoot = from ? (thread.find((s) => !s.parentId) ?? thread[0]) : undefined
    const runRegister: StoryRegister = from ? (threadRoot?.register ?? 'standard') : settings.storyRegister
    const { recurWords, commonWords } = wordPools(runRegister)
    const input: LearnDraftOpts = {
      deck: deck!,
      learningWords: cards!.filter(inRotation).map((c) => c.word),
      vocabLevel,
      topic: from ? undefined : topic || undefined,
      lengthWords: length,
      register: runRegister,
      outline: threadRoot?.outline,
      partIndex: thread.length,
      focusWords,
      recurWords,
      commonWords,
      continueFrom: from
        ? {
            title: from.title,
            story: from.story,
            direction: steer || undefined,
            bible: from.bible,
            topic: threadRoot?.topic,
          }
        : undefined,
    }
    return { from, steer, runRegister, input }
  }

  function registerLabel(reg: StoryRegister): string {
    return reg === 'friend' ? 'Told by a friend' : reg === 'casual' ? 'Casual' : 'Standard'
  }

  function effectiveRegister(reg: StoryRegister, fmt: StoryFormat): StoryRegister {
    return fmt === 'script' && reg === 'friend' ? 'casual' : reg
  }

  /** Build the next prompt from the form as it stands, and show it. */
  function showPrompt() {
    const band = bandFor(vocabLevel)
    if (continuing) {
      const rootId = continuing.parentId ?? continuing.id
      const thread = (savedStories ?? [])
        .filter((s) => s.id === rootId || s.parentId === rootId)
        .sort((a, b) => a.createdAt - b.createdAt)
      const root = thread.find((s) => !s.parentId) ?? thread[0]
      if (root?.novel) {
        const fmt: StoryFormat = root.novel.format ?? 'prose'
        const reg = effectiveRegister(root.register ?? 'standard', fmt)
        const chapterNumber = thread.length + 1
        const { recurWords } = wordPools(reg)
        const optionalWords = selectOptionalWords({
          focusWords,
          recurWords,
          language: deck!.language,
          register: reg,
        })
        const { prompt } = buildDirectorPrompt({
          blueprint: root.novel,
          chapterNumber,
          lengthWords: length,
          register: reg,
          native,
          previousChapter: { title: continuing.title, story: continuing.story },
          ledger: continuing.ledger,
          nudge: direction.trim() || undefined,
        })
        setPreview({
          data: {
            title: `Chapter ${chapterNumber} Director prompt`,
            facts: [
              ['Book', `${root.novel.bookTitle} (Ch ${chapterNumber} of ${root.novel.totalChapters})`],
              ['Format', fmt === 'script' ? 'Script (spoken dialogue)' : 'Prose'],
              ['Speech', registerLabel(reg)],
              ['Difficulty', `${band.label} · ${band.cefr} · ~${band.commonWords} commonest words`],
              ['Target length', `about ${length.toLocaleString()} words`],
            ],
            optionalWords,
            optionalWordsLabel: 'Optional study words handed to prose writer (max 8)',
            prompt,
            note: `Stage 2 (Pro Director) produces ${withArticle(native)} scene plan from this prompt. Stage 3 (Flash Writer) then renders the chapter in ${deck!.language}, followed by simplification, continuity ledger update, translation, and glossary.`,
          },
        })
        return
      }
    }

    if (!continuing && pitchBlueprint) {
      const fmt: StoryFormat = pitchBlueprint.format ?? 'prose'
      const reg = effectiveRegister(settings.storyRegister, fmt)
      const { recurWords } = wordPools(reg)
      const optionalWords = selectOptionalWords({
        focusWords,
        recurWords,
        language: deck!.language,
        register: reg,
      })
      const { prompt } = buildDirectorPrompt({
        blueprint: pitchBlueprint,
        chapterNumber: 1,
        lengthWords: length,
        register: reg,
        native,
      })
      setPreview({
        data: {
          title: 'Chapter 1 Director prompt',
          facts: [
            ['Book', `${pitchBlueprint.bookTitle} (${pitchBlueprint.totalChapters} ch)`],
            ['Format', fmt === 'script' ? 'Script (spoken dialogue)' : 'Prose'],
            ['Speech', registerLabel(reg)],
            ['Difficulty', `${band.label} · ${band.cefr} · ~${band.commonWords} commonest words`],
            ['Target length', `about ${length.toLocaleString()} words`],
          ],
          optionalWords,
          optionalWordsLabel: 'Optional study words handed to prose writer (max 8)',
          prompt,
          note: `Stage 2 (Pro Director) produces ${withArticle(native)} scene plan from this prompt. Stage 3 (Flash Writer) renders Chapter 1 from that scene plan.`,
        },
      })
      return
    }

    if (!continuing && kind === 'dialogue') {
      const prompt = buildDialogueBrief({
        language: deck!.language,
        topic: topic.trim(),
        lengthWords: dialogueLength,
        level: dialogueLevel,
        targetWords: dialogueWords,
      })
      const lvl = DIALOGUE_LEVELS.find((l) => l.id === dialogueLevel) ?? DIALOGUE_LEVELS[1]
      setPreview({
        data: {
          title: 'Dialogue prompt preview',
          facts: [
            ['Kind', 'Situation dialogue'],
            ['Level', langCode === 'zh' ? lvl.zhLabel : lvl.label],
            ['Length asked for', `about ${dialogueLength.toLocaleString()} words`],
          ],
          optionalWords: dialogueWords,
          optionalWordsLabel: 'Target words to weave in',
          prompt,
          note: 'Written in a single creative pass so natural spoken 口语 and domain terms are kept intact, then translated and glossed in the background.',
        },
      })
      return
    }

    if (!continuing && kind === 'story') {
      const reg = effectiveRegister(settings.storyRegister, format)
      const { avoidThemes, avoidNames } = recentHistory()
      const prompt = buildArchitectPrompt({
        deck: deck!,
        topic: topic.trim() || undefined,
        totalChapters: chapters,
        lengthWords: length,
        register: reg,
        vibe,
        format,
        avoidThemes,
        avoidNames,
      })
      const vibeLabel = NOVEL_VIBES.find((v) => v.id === vibe)?.label
      setPreview({
        data: {
          title: chapters === 1 ? 'Story Architect prompt' : 'Novel Architect prompt',
          facts: [
            ['Format', format === 'script' ? 'Script (spoken dialogue)' : 'Prose'],
            ['Length', chapters === 1 ? 'Short story (1 chapter)' : `${chapters} chapters`],
            ...(vibe !== 'auto' && vibeLabel ? ([['Vibe', vibeLabel]] as [string, string][]) : []),
            ['Speech', registerLabel(reg)],
            ['Difficulty', `${band.label} · ${band.cefr} · ~${band.commonWords} commonest words`],
            ['Chapter length', `about ${length.toLocaleString()} words`],
          ],
          prompt,
          note: `Stage 1 (Pro Architect) designs the full cast, character voices, setups, and chapter roadmap in ${native}, showing you a spoiler-free pitch before Chapter 1 is written.`,
        },
      })
      return
    }

    const { runRegister, input } = learnInputs()
    const brief = buildLearnBrief(input)
    setPreview({
      data: {
        title: 'Learn prompt preview',
        facts: [
          ['Kind', 'Learn (explains a real topic)'],
          ['Speech', registerLabel(runRegister)],
          ['Difficulty', `${band.label} · ${band.cefr} · ~${band.commonWords} commonest words`],
          ['Length asked for', `about ${input.lengthWords.toLocaleString()} words`],
          ...(input.continueFrom ? ([['Continuing', `“${input.continueFrom.title}”`]] as [string, string][]) : []),
        ],
        optionalWords: brief.wanted,
        optionalWordsLabel: 'Words handed to the writer (trimmed to 20)',
        prompt: brief.prompt,
        retryPrompt: brief.retryPrompt,
        note: brief.needsPlan
          ? 'A new Learn series is planned by a separate call first; that plan then appears in this prompt.'
          : 'After writing, separate calls extend if short, simplify words, update series notes, translate, and gloss.',
      },
      reroll: showPrompt,
    })
  }

  function handleGenerationError(e: unknown) {
    if (e instanceof ApiError && e.status === 401) {
      setError('Your session expired — reload the page and sign in again.')
    } else if (e instanceof ApiError && e.status === 429) {
      setError('Rate limited by the API — wait a moment and try again.')
    } else {
      setError((e instanceof Error && e.message) || 'Generation failed. Please try again.')
    }
  }

  /** Stage 1: Architect a new novel/short story and show its spoiler-free pitch. */
  async function designPitch() {
    setLoading(true)
    setSteps([])
    setError('')
    try {
      const trace = createTrace(setSteps)
      const { avoidThemes, avoidNames } = recentHistory()
      const reg = effectiveRegister(settings.storyRegister, format)
      const bp = await trace.step(
        'architect',
        chapters === 1 ? 'Designing the story' : 'Designing the novel',
        (onMeta) =>
          architectNovel({
            deck: deck!,
            topic: topic.trim() || undefined,
            totalChapters: chapters,
            lengthWords: length,
            register: reg,
            vibe,
            format,
            avoidThemes,
            avoidNames,
            onMeta,
          }),
        (res) => `${res.cast.length} characters · ${res.totalChapters} ch`,
      )
      setPitchBlueprint(bp)
      setPitchFeedback('')
    } catch (e) {
      handleGenerationError(e)
    } finally {
      setLoading(false)
    }
  }

  /** Revise the pre-Chapter-1 pitch/blueprint using the reader's feedback. */
  async function revisePitch() {
    if (!pitchBlueprint || !pitchFeedback.trim()) return
    setLoading(true)
    setSteps([])
    setError('')
    try {
      const trace = createTrace(setSteps)
      const reg = effectiveRegister(settings.storyRegister, pitchBlueprint.format ?? 'prose')
      const revised = await trace.step(
        'revise-architect',
        'Revising the pitch',
        (onMeta) =>
          reviseNovelBlueprint({
            deck: deck!,
            blueprint: pitchBlueprint,
            feedback: pitchFeedback.trim(),
            register: reg,
            lengthWords: length,
            onMeta,
          }),
        (res) => `${res.cast.length} characters · ${res.totalChapters} ch`,
      )
      setPitchBlueprint(revised)
      setPitchFeedback('')
    } catch (e) {
      handleGenerationError(e)
    } finally {
      setLoading(false)
    }
  }

  /** Pre-generate the next novel chapter silently in the background while
   *  the reader finishes the current one (never interrupts reading or timer). */
  async function prepareNextChapter(root: SavedStory, latest: SavedStory, chapterNumber: number) {
    if (!root.novel || preparingRef.current.has(root.id)) return
    preparingRef.current.add(root.id)
    setPrep({ rootId: root.id, chapterNumber, label: 'Planning' })
    try {
      const reg = effectiveRegister(root.register ?? 'standard', root.novel.format ?? 'prose')
      const { recurWords } = wordPools(reg)
      const createdAt = Date.now()
      const res = await generateNovelChapter({
        deck: deck!,
        blueprint: root.novel,
        chapterNumber,
        lengthWords: length,
        vocabLevel,
        register: reg,
        previousChapter: { title: latest.title, story: latest.story },
        previousLedger: latest.ledger,
        focusWords,
        recurWords,
        onProgress: (stepsList) => {
          const cur = stepsList.find((s) => s.ms == null)?.label
          if (cur) setPrep((p) => (p && p.rootId === root.id ? { ...p, label: cur } : p))
        },
      })
      if (res.updatedBlueprint !== root.novel) {
        await db.stories.update(root.id, { novel: res.updatedBlueprint })
      }
      const record: Omit<SavedStory, 'id'> = {
        deckId,
        translation: '',
        glossary: [],
        summary: '',
        focusWords: focusWords.length > 0 ? focusWords : undefined,
        register: isCasual(reg) ? reg : undefined,
        parentId: root.id,
        createdAt,
        title: res.title,
        story: res.story,
        characterNames: res.characterNames,
        bible: res.bible,
        ledger: res.ledger,
        scenePlan: res.scenePlan,
      }
      const id = await db.stories.add(record)
      setPrep((p) => (p && p.rootId === root.id ? null : p))
      void annotate({ ...record, id })
    } catch (e) {
      const msg = (e instanceof Error && e.message) || 'Could not prepare next chapter.'
      setPrep({ rootId: root.id, chapterNumber, label: '', error: msg })
    } finally {
      preparingRef.current.delete(root.id)
    }
  }

  /** Write Chapter 1 (from pitch) or Chapter N (continuing a novel). */
  async function runNovelChapter(opts: {
    blueprint: NovelBlueprint
    rootId?: number
    chapterNumber: number
    previous?: SavedStory
    register: StoryRegister
    nudgeText?: string
  }) {
    setLoading(true)
    setSteps([])
    setError('')
    try {
      const { blueprint, rootId, chapterNumber, previous, register: reg, nudgeText } = opts
      const { recurWords } = wordPools(reg)
      const chosenNudge = nudgeText?.trim() || undefined
      let id: number | null = null
      const createdAt = Date.now()
      const base = () => ({
        deckId,
        translation: '',
        glossary: [],
        summary: '',
        focusWords: focusWords.length > 0 ? focusWords : undefined,
        chosen: chosenNudge,
        topic: rootId ? undefined : topic.trim() || undefined,
        register: isCasual(reg) ? reg : undefined,
        parentId: rootId,
        createdAt,
      })

      const res = await generateNovelChapter({
        deck: deck!,
        blueprint,
        chapterNumber,
        lengthWords: length,
        vocabLevel,
        register: reg,
        previousChapter: previous ? { title: previous.title, story: previous.story } : undefined,
        previousLedger: previous?.ledger,
        nudge: chosenNudge,
        focusWords,
        recurWords,
        onDraft: async (first) => {
          id = await db.stories.add({ ...base(), title: first.title, story: first.story })
        },
        onProgress: setSteps,
      })

      if (rootId && res.updatedBlueprint !== blueprint) {
        await db.stories.update(rootId, { novel: res.updatedBlueprint })
      }
      const record: Omit<SavedStory, 'id'> = {
        ...base(),
        title: res.title,
        story: res.story,
        characterNames: res.characterNames,
        bible: res.bible,
        ledger: res.ledger,
        scenePlan: res.scenePlan,
        ...(rootId ? {} : { novel: res.updatedBlueprint }),
      }
      if (id === null) id = await db.stories.add(record)
      else await db.stories.update(id, record)

      setPitchBlueprint(null)
      setPitchFeedback('')
      setContinuing(null)
      setDirection('')
      setNudge('')
      openStory({ ...record, id })
      window.scrollTo({ top: 0 })
    } catch (e) {
      handleGenerationError(e)
    } finally {
      setLoading(false)
    }
  }

  /** Generate a Learn part (fresh or continuing) or continue a Novel from the form. */
  async function run() {
    if (continuing) {
      const rootId = continuing.parentId ?? continuing.id
      const thread = (savedStories ?? [])
        .filter((s) => s.id === rootId || s.parentId === rootId)
        .sort((a, b) => a.createdAt - b.createdAt)
      const root = thread.find((s) => !s.parentId) ?? thread[0]
      if (root?.novel) {
        const fmt: StoryFormat = root.novel.format ?? 'prose'
        await runNovelChapter({
          blueprint: root.novel,
          rootId: root.id,
          chapterNumber: thread.length + 1,
          previous: continuing,
          register: effectiveRegister(root.register ?? 'standard', fmt),
          nudgeText: direction,
        })
        return
      }
    } else if (kind === 'dialogue') {
      setLoading(true)
      setSteps([])
      setError('')
      try {
        let id: number | null = null
        const createdAt = Date.now()
        const trimmedTopic = topic.trim()
        const focus = dialogueWords.length > 0 ? [...dialogueWords] : undefined
        const base = () => ({
          deckId,
          translation: '',
          glossary: [],
          summary: '',
          focusWords: focus,
          topic: trimmedTopic || undefined,
          kind: 'dialogue' as const,
          register: 'casual' as const,
          createdAt,
        })
        const prose = await writeDialogueDraft({
          deck: deck!,
          topic: trimmedTopic,
          lengthWords: dialogueLength,
          level: dialogueLevel,
          targetWords: dialogueWords,
          onDraft: async (first) => {
            id = await db.stories.add({ ...base(), title: first.title, story: first.story })
          },
          onProgress: setSteps,
        })
        const record: Omit<SavedStory, 'id'> = {
          ...base(),
          title: prose.title,
          story: prose.story,
          characterNames: prose.characterNames,
          bible: prose.bible,
        }
        if (id === null) id = await db.stories.add(record)
        else await db.stories.update(id, record)
        setDialogueWords([])
        setDialogueWordInput('')
        openStory({ ...record, id })
        window.scrollTo({ top: 0 })
      } catch (e) {
        handleGenerationError(e)
      } finally {
        setLoading(false)
      }
      return
    } else if (kind === 'paste') {
      const normalized = pasteText
        .replace(/\r\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
      if (!normalized) return
      const firstLine = normalized
        .split('\n')
        .map((l) => l.trim())
        .find(Boolean) ?? 'Pasted text'
      const fallbackTitle =
        firstLine.length > 32 ? `${firstLine.slice(0, 32).trimEnd()}…` : firstLine
      const record: Omit<SavedStory, 'id'> = {
        deckId,
        title: pasteTitle.trim() || fallbackTitle,
        story: normalized,
        translation: '',
        glossary: [],
        summary: '',
        kind: 'paste',
        createdAt: Date.now(),
      }
      const id = await db.stories.add(record)
      setPasteTitle('')
      setPasteText('')
      openStory({ ...record, id })
      window.scrollTo({ top: 0 })
      return
    } else if (kind === 'story') {
      if (pitchBlueprint) {
        await runNovelChapter({
          blueprint: pitchBlueprint,
          chapterNumber: 1,
          register: effectiveRegister(settings.storyRegister, pitchBlueprint.format ?? 'prose'),
        })
      } else {
        await designPitch()
      }
      return
    }

    setLoading(true)
    setSteps([])
    setError('')
    try {
      const { from, steer, runRegister, input } = learnInputs()
      let id: number | null = null
      const createdAt = Date.now()
      const base = () => ({
        deckId,
        translation: '',
        glossary: [],
        summary: '',
        focusWords: focusWords.length > 0 ? focusWords : undefined,
        chosen: from && steer ? steer : undefined,
        topic: from ? undefined : topic.trim() || undefined,
        kind: 'learn' as const,
        register: isCasual(runRegister) ? runRegister : undefined,
        parentId: from ? (from.parentId ?? from.id) : undefined,
        createdAt,
      })
      const draft = await writeLearnDraft({
        ...input,
        onDraft: async (first) => {
          id = await db.stories.add({ ...base(), title: first.title, story: first.story })
        },
        onProgress: setSteps,
      })
      const record: Omit<SavedStory, 'id'> = {
        ...base(),
        title: draft.title,
        story: draft.story,
        characterNames: draft.characterNames,
        bible: draft.bible,
        outline: draft.outline,
      }
      if (id === null) id = await db.stories.add(record)
      else await db.stories.update(id, record)
      setContinuing(null)
      setDirection('')
      openStory({ ...record, id })
      window.scrollTo({ top: 0 })
    } catch (e) {
      handleGenerationError(e)
    } finally {
      setLoading(false)
    }
  }

  /** Top up any words missing from `glossary` via batched `defineWords` calls. */
  async function topUpGlossaryStragglers(saved: SavedStory, glossary: SavedStory['glossary']) {
    if (!deck) return
    if (langCode === 'zh') {
      const w = await loadZhBaseWords()
      setZhBaseWords((cur) => cur ?? w)
    }
    const stragglers = missingDefinitions({ ...saved, glossary }, cards ?? [], langCode)
    if (stragglers.length === 0) return
    try {
      const batches: (typeof stragglers)[] = []
      for (let i = 0; i < stragglers.length; i += DEFINE_BATCH) {
        batches.push(stragglers.slice(i, i + DEFINE_BATCH))
      }
      const maps = await Promise.all(
        batches.map((batch) =>
          defineWords({
            deck,
            words: batch.map(({ word, sentence }) => ({ word, sentence })),
          }).catch(() => new Map()),
        ),
      )
      const added: SavedStory['glossary'] = []
      batches.forEach((batch, bi) => {
        const map = maps[bi]
        for (const m of batch) {
          const got = map.get(m.word.trim().toLowerCase())
          if (got) {
            added.push({
              word: m.word,
              meaning: got.meaning,
              isNew: got.isContentWord,
              roman: got.roman,
              emoji: got.emoji,
              root: got.root,
              rootMeaning: got.rootMeaning,
              band: bandOf(got.band),
            })
          }
        }
      })
      if (added.length > 0) {
        const rec = await db.stories.get(saved.id)
        if (rec) {
          const seen = new Set((rec.glossary ?? []).map((e) => defKey(e.word)))
          const fresh = added.filter((e) => {
            const k = defKey(e.word)
            return k && !seen.has(k) && seen.add(k)
          })
          if (fresh.length > 0) {
            const fullGlossary = [...(rec.glossary ?? []), ...fresh]
            await db.stories.update(saved.id, { glossary: fullGlossary })
            setStory((cur) => (cur && cur.id === saved.id ? { ...cur, glossary: fullGlossary } : cur))
          }
        }
      }
    } catch (err) {
      console.warn('[story] glossary straggler top-up failed', err)
    }
  }

  /** Fill in the English, the summary and the glossary of a story that is
   *  already saved and already readable. Runs after generation, and again
   *  whenever a story is opened without them — an annotation lost to a closed
   *  tab or a failed pass is repaired by reading the story again, and the
   *  reader waits for none of it. */
  async function annotate(saved: SavedStory) {
    if (!deck || annotating.current.has(saved.id)) return
    annotating.current.add(saved.id)
    setAnnotatingId(saved.id)
    try {
      // What the rest of this thread has already been glossed with: reused
      // verbatim rather than asked for a second time.
      const rootId = saved.parentId ?? saved.id
      const root = saved.parentId ? savedStories?.find((s) => s.id === rootId) : saved
      const isScript =
        saved.kind === 'dialogue' ||
        root?.novel?.format === 'script' ||
        looksLikeScript(saved.story)
      const knownGlossary = (savedStories ?? [])
        .filter((s) => s.id !== saved.id && (s.parentId ?? s.id) === rootId)
        .flatMap((s) => s.glossary ?? [])
      const { translation, summary, glossary } = await annotateStory({
        deck,
        prose: {
          title: saved.title,
          story: saved.story,
          characterNames: saved.characterNames ?? [],
          bible: saved.bible ?? { logline: '', cast: [], places: [], facts: [], openThreads: [] },
        },
        bankWords: (cards ?? []).filter((c) => c.known || inRotation(c)).map((c) => c.word),
        knownGlossary,
        kind: saved.kind,
        isScript,
      })
      await db.stories.update(saved.id, { translation, summary, glossary })
      setStory((cur) => (cur?.id === saved.id ? { ...cur, translation, summary, glossary } : cur))
      await topUpGlossaryStragglers(saved, glossary)
    } catch (e) {
      // Nothing is lost: the story is on disk, words resolve on tap, and
      // opening it again tries the whole thing once more.
      console.warn('[story] annotation failed — reopening the story retries it', e)
    } finally {
      annotating.current.delete(saved.id)
      setAnnotatingId((cur) => (cur === saved.id ? null : cur))
    }
  }

  /** Rebuild a saved story's glossary from scratch (helpful for replacing old
   *  1-character entries or incomplete runs). */
  async function refreshGlossary(saved: SavedStory) {
    if (!deck || annotating.current.has(saved.id) || filling !== null) return
    annotating.current.add(saved.id)
    setAnnotatingId(saved.id)
    setFillError('')
    try {
      if (langCode === 'zh') {
        const w = await loadZhBaseWords()
        setZhBaseWords((cur) => cur ?? w)
      }
      const root = saved.parentId ? savedStories?.find((s) => s.id === saved.parentId) : saved
      const isScript =
        saved.kind === 'dialogue' ||
        root?.novel?.format === 'script' ||
        looksLikeScript(saved.story)
      const { translation, summary, glossary } = await annotateStory({
        deck,
        prose: {
          title: saved.title,
          story: saved.story,
          characterNames: saved.characterNames ?? [],
          bible: saved.bible ?? { logline: '', cast: [], places: [], facts: [], openThreads: [] },
        },
        bankWords: (cards ?? []).filter((c) => c.known || inRotation(c)).map((c) => c.word),
        knownGlossary: [],
        kind: saved.kind,
        isScript,
      })
      const nextTranslation = translation || saved.translation
      const nextSummary = summary || saved.summary
      await db.stories.update(saved.id, {
        translation: nextTranslation,
        summary: nextSummary,
        glossary,
      })
      setStory((cur) =>
        cur?.id === saved.id
          ? { ...cur, translation: nextTranslation, summary: nextSummary, glossary }
          : cur,
      )
      await topUpGlossaryStragglers(saved, glossary)
    } catch (e) {
      setFillError((e instanceof Error && e.message) || 'Refresh failed — please try again.')
    } finally {
      annotating.current.delete(saved.id)
      setAnnotatingId((cur) => (cur === saved.id ? null : cur))
    }
  }

  function openStory(s: SavedStory) {
    setStory(s)
    // A story saved without its annotations — just generated, or interrupted
    // last time — gets them now, in the background, while it is read.
    if (!s.translation && (s.glossary?.length ?? 0) === 0) void annotate(s)
    setShowTranslation(false)
    setOpenParas(new Set())
    setSelected(null)
    setNudge('')
    setInInput(false)
    // Land on the saved reading marker so "resume where I left off" is one tap.
    setActiveSentence(s.bookmark ?? null)
    setBaselineKeys(new Set((cards ?? []).map((c) => defKey(c.word))))
    setBaselineStatus(new Map((cards ?? []).map((c) => [defKey(c.word), statusOf(c)])))
    // Remember it as the most recently read story (homepage shortcut).
    void db.stories.update(s.id, { lastOpenedAt: Date.now() })
  }

  async function deleteStory(id: number) {
    // Deleting a thread root removes its continuation parts too.
    await db.stories.where('parentId').equals(id).delete()
    await db.stories.delete(id)
  }

  /** Flip a story between finished and unfinished. `setStory` keeps the open
   *  reader in step — it holds its own copy of the row, not a live query. */
  async function toggleFinished(s: SavedStory) {
    const finishedAt = s.finishedAt ? undefined : Date.now()
    await db.stories.update(s.id, { finishedAt })
    setStory((cur) => (cur && cur.id === s.id ? { ...cur, finishedAt } : cur))
  }

  // Continue a thread: new parts always pick up from its latest part.
  function continueThread(root: SavedStory, parts: SavedStory[]) {
    setContinuing(parts.length > 0 ? parts[parts.length - 1] : root)
    setPitchBlueprint(null)
    setPitchFeedback('')
    setDirection('')
    setStory(null)
    setError('')
  }

  // Read the story aloud, sentence by sentence, highlighting the current one.
  // Uses the deck-language system voice — same voices as study/listen, offline.
  // Publishes a media session so lock-screen / headphone controls drive it and
  // a keep-alive timer holds playback through a screen-off / backgrounded tab.
  async function readAloud(startIdx: number) {
    const my = ++runRef.current
    stopSpeaking()
    setReading(true)
    // Hold the tab audible + ping speech, so playback survives a locked screen.
    // Started synchronously here so the silent audio inherits the tap's gesture.
    keepAliveRef.current?.()
    keepAliveRef.current = keepSpeechAlive()
    audioFocusRef.current?.()
    audioFocusRef.current = holdAudioFocus()
    if (story) {
      setMediaSession({
        title: story.title,
        artist: deck?.name,
        onPlay: () => readAloud(activeSentence ?? 0),
        onPause: pauseReading,
        onPrev: () => skip(-1),
        onNext: () => skip(1),
      })
      setMediaPlaybackState('playing')
    }
    const voices = await loadVoices()
    const voice = preferredVoice(voices, langCode)
    for (let i = startIdx; i < sentences.length; i++) {
      if (runRef.current !== my) return
      setActiveSentence(i)
      const text = spokenTextForSentence(sentences[i], isScriptView)
      if (text) {
        // With a word gap, the voice gets one word at a time: it has no way to
        // be told to wait mid-sentence. Each word loses the sentence's tune,
        // which is the price of the time to think.
        const gap = wordGapRef.current
        const pieces =
          gap > 0
            ? tokenizeWords(text, langCode, storyLexicon).filter((t) => !!defKey(t))
            : [text]
        for (const [w, piece] of pieces.entries()) {
          if (runRef.current !== my) return
          await speak(piece, { voice, lang: langCode ?? undefined, rate: rateRef.current })
          if (gap > 0 && w < pieces.length - 1 && runRef.current === my) {
            await new Promise((r) => setTimeout(r, gap))
          }
        }
        // A beat to take the sentence in. Pausing or skipping during it starts
        // a new run, and this one ends at the check below.
        if (runRef.current === my && i < sentences.length - 1) {
          await new Promise((r) => setTimeout(r, SENTENCE_PAUSE_MS))
        }
      }
      if (runRef.current !== my) return
    }
    if (runRef.current === my) {
      setReading(false)
      setActiveSentence(null)
      releaseBackgroundAudio()
      setMediaPlaybackState('none')
    }
  }

  // Release the background-playback holds (silent audio + speech ping).
  function releaseBackgroundAudio() {
    keepAliveRef.current?.()
    keepAliveRef.current = null
    audioFocusRef.current?.()
    audioFocusRef.current = null
  }

  function pauseReading() {
    runRef.current++
    stopSpeaking()
    setReading(false) // keep activeSentence so play resumes from here
    releaseBackgroundAudio()
    setMediaPlaybackState('paused')
  }

  // Speak a single word (used by the definition popup's pronounce button).
  async function pronounce(text: string) {
    stopSpeaking()
    await speakIn(text, langCode, { rate })
  }

  // Sentence that holds the marker (or auto-saved scroll position) for read-aloud resume.
  const resumeWordIdx = story?.bookmark ?? story?.autoPosition
  const bookmarkSentence =
    resumeWordIdx != null ? (layout.wordToSentence[resumeWordIdx] ?? 0) : null

  function toggleReading() {
    if (reading) pauseReading()
    else readAloud(activeSentence ?? bookmarkSentence ?? 0)
  }

  // Move the active sentence; restart playback there if currently reading.
  function skip(delta: number) {
    const from = activeSentence ?? bookmarkSentence ?? 0
    const next = Math.max(0, Math.min(sentences.length - 1, from + delta))
    if (reading) readAloud(next)
    else setActiveSentence(next)
  }

  async function setBookmark(wordIdx: number | undefined) {
    if (!story) return
    await db.stories.update(story.id, { bookmark: wordIdx })
    setStory({ ...story, bookmark: wordIdx })
  }

  function jumpToBookmark() {
    if (bookmarkSentence == null) return
    setActiveSentence(bookmarkSentence)
    bookmarkWordRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  function changeFontScale(delta: number) {
    const next = Math.round(
      Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, settings.storyFontScale + delta)) * 100,
    ) / 100
    saveSettings({ storyFontScale: next })
  }

  // Tap a word. In mark mode it drops the reading marker there; otherwise it
  // shows the definition (from the glossary/deck — instant, offline, no AI).
  // Words the glossary missed get an on-demand AI lookup, cached into the story.
  // Every tap that resolves to a card also bumps that card's lookup count — the
  // "struggle" signal used to sort the deck.
  function onWordTap(token: string, wordIdx: number) {
    if (Date.now() < suppressClickUntilRef.current) {
      suppressClickUntilRef.current = 0
      return
    }
    if (marking) {
      setMarking(false)
      setBookmark(wordIdx)
      setActiveSentence(layout.wordToSentence[wordIdx] ?? null)
      return
    }
    const key = defKey(token)
    // Bare numerals and symbols are tappable but have nothing to define —
    // never worth a round trip, least of all one that can't be made offline.
    if (!key || !/\p{L}/u.test(key)) return
    const display = token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    // The deck word this token belongs to (itself or a morphological root).
    const deckKey = resolveDeckKey(key)
    const rootCard = deckKey ? cardByKey.get(deckKey) : undefined
    if (rootCard) recordLookup(rootCard.id)
    // Needing the meaning is the evidence the word has not stuck yet — this
    // brings its highlight back to full colour (see `fadeLevel`).
    void recordWordTap(deckId, key)

    const si = layout.wordToSentence[wordIdx]
    const sentence = si != null ? sentences[si]?.trim() : undefined

    const def = defs.get(key)
    if (def) {
      // Exact glossary/deck entry — its own meaning is authoritative. Trust the
      // bank (surface or root) over the model's isNew flag for the "new" pill.
      setSelected({ ...def, isNew: !deckKey, sentence })
      return
    }
    if (rootCard) {
      // No exact entry, but the word is an inflected form of a known card — show
      // that card's meaning and flag which root it came from.
      setSelected({
        word: display,
        meaning: rootCard.meaning,
        isNew: false,
        root: rootCard.word,
        rootInDeck: true,
        roman: romanFor(display, rootCard.roman),
        emoji: rootCard.emoji,
        sentence,
      })
      return
    }
    setSelected({ word: display, meaning: '', isNew: true, loading: true, sentence })
    void lookupMissing(display, key, sentence)
  }

  async function toggleSentenceNote(targetSentence: string) {
    const key = targetSentence.trim()
    if (!key || !story || !deck) return
    if (story.sentenceNotes?.[key]) {
      setSentenceNoteOpen((o) => !o)
      return
    }
    setSentenceNoteBusy(true)
    setSentenceNoteError('')
    try {
      const si = sentences.findIndex((s) => s.trim() === key)
      const context =
        si >= 0
          ? sentences.slice(Math.max(0, si - 1), si + 2).map((s) => s.trim()).join(' ')
          : undefined
      const note = await explainSentence({ deck, sentence: key, context })
      const sid = story.id
      const rec = await db.stories.get(sid)
      const nextNotes = { ...(rec?.sentenceNotes ?? story.sentenceNotes ?? {}), [key]: note }
      await db.stories.update(sid, { sentenceNotes: nextNotes })
      setStory((cur) => (cur && cur.id === sid ? { ...cur, sentenceNotes: nextNotes } : cur))
      setSentenceNoteOpen(true)
    } catch (e) {
      setSentenceNoteError(e instanceof Error ? e.message : 'Could not translate sentence.')
    } finally {
      setSentenceNoteBusy(false)
    }
  }

  // Bump a card's story lookup counter (the deck "struggle" sort metric).
  // Uses modify() so the read-and-increment happens inside one transaction —
  // rapid taps on the same card can't lose an increment to a read/write race.
  async function recordLookup(cardId: number) {
    await db.cards.where('id').equals(cardId).modify((c) => {
      c.lookups = (c.lookups ?? 0) + 1
    })
  }

  // Fetch a definition the glossary missed and persist it into the saved
  // story's glossary so every future tap is instant and offline.
  async function lookupMissing(display: string, key: string, sentence?: string) {
    const sid = story?.id
    try {
      const res = await defineWord({ deck: deck!, word: display, sentence })
      const entry = {
        word: display,
        meaning: res.meaning,
        // Reached only when the word has no card or known root, so "new" hinges
        // purely on it being a content word (keeps function words off the chips).
        isNew: res.isContentWord,
        roman: res.roman || undefined,
        emoji: res.emoji || undefined,
        root: res.root || undefined,
        rootMeaning: res.rootMeaning || undefined,
        band: bandOf(res.band),
      }
      if (sid != null) {
        const rec = await db.stories.get(sid)
        if (rec) {
          const glossary = [...(rec.glossary ?? []), entry]
          await db.stories.update(sid, { glossary })
          setStory((cur) => (cur && cur.id === sid ? { ...cur, glossary } : cur))
        }
      }
      setSelected((sel) =>
        sel?.loading && defKey(sel.word) === key
          ? {
              ...entry,
              roman: romanFor(entry.word, entry.roman),
              isNew: true,
              sentence: sel.sentence,
            }
          : sel,
      )
    } catch {
      setSelected((sel) =>
        sel?.loading && defKey(sel.word) === key ? { ...sel, loading: false, failed: true } : sel,
      )
    }
  }

  // Fetch, in bulk, every definition a story is still missing and write them
  // into its saved glossary — the "make this readable on a plane" button. Same
  // work `lookupMissing` does one tap at a time, done while there's a network.
  async function fillGlossary(targets: SavedStory[]) {
    if (langCode === 'zh') {
      const w = await loadZhBaseWords()
      setZhBaseWords((cur) => cur ?? w)
    }
    const jobs = targets
      .map((s) => ({ story: s, words: missingDefinitions(s, cards ?? [], langCode) }))
      .filter((j) => j.words.length > 0)
    const total = jobs.reduce((n, j) => n + j.words.length, 0)
    if (total === 0) return
    setFillError('')
    setFilling([0, total])
    let done = 0
    try {
      for (const job of jobs) {
        const added: SavedStory['glossary'] = []
        for (let i = 0; i < job.words.length; i += DEFINE_BATCH) {
          const batch = job.words.slice(i, i + DEFINE_BATCH)
          const map = await defineWords({
            deck: deck!,
            words: batch.map(({ word, sentence }) => ({ word, sentence })),
          })
          for (const m of batch) {
            const got = map.get(m.word.trim().toLowerCase())
            if (got)
              added.push({
                word: m.word,
                meaning: got.meaning,
                isNew: got.isContentWord,
                roman: got.roman,
                emoji: got.emoji,
                root: got.root,
                rootMeaning: got.rootMeaning,
                band: bandOf(got.band),
              })
          }
          done += batch.length
          setFilling([done, total])
        }
        if (added.length === 0) continue
        // Re-read before writing: the reader may have tapped words into this
        // same glossary while the batches were in flight.
        const rec = await db.stories.get(job.story.id)
        if (!rec) continue
        const glossary = [...(rec.glossary ?? []), ...added]
        await db.stories.update(job.story.id, { glossary })
        setStory((cur) => (cur && cur.id === job.story.id ? { ...cur, glossary } : cur))
      }
    } catch (e) {
      setFillError((e instanceof Error && e.message) || 'Lookup failed — please try again.')
    } finally {
      setFilling(null)
    }
  }

  async function addWord(
    word: string,
    meaning: string,
    status: WordStatus = 'inStudy',
    roman?: string,
    // Carried over from the definition, so a word added while reading arrives in
    // the deck with the same mnemonic it was met with.
    emoji?: string,
    example?: string,
    exampleTranslation?: string,
    favorite = false,
  ): Promise<number> {
    return db.cards.add({
      deckId,
      word,
      meaning,
      example: (example ?? '').trim(),
      exampleTranslation: exampleTranslation?.trim() || undefined,
      roman: roman || undefined,
      emoji: emoji || undefined,
      ...newCardDefaults(),
      ...statusPatch(status),
      ...(favorite ? favoritePatch(true) : {}),
    })
  }

  function showTriageToast(word: string, actionLabel: string, undo?: () => Promise<void>) {
    if (triageToastTimerRef.current) clearTimeout(triageToastTimerRef.current)
    triageUndoRef.current = undo ?? null
    setTriageToast({ id: Date.now(), word, actionLabel, canUndo: !!undo })
    triageToastTimerRef.current = window.setTimeout(() => {
      setTriageToast(null)
      triageUndoRef.current = null
    }, 4000)
  }

  async function undoTriage() {
    const fn = triageUndoRef.current
    triageUndoRef.current = null
    if (triageToastTimerRef.current) clearTimeout(triageToastTimerRef.current)
    setTriageToast(null)
    if (fn) await fn()
  }

  /** Commit a single-gesture radial (or keyboard) triage action for a word.
   *  Unlike `onWordTap`, dragging directly to Known or Ignore never pollutes
   *  struggle/lookup metrics. */
  async function commitTriageAction(token: string, wordIdx: number, action: TriageAction) {
    const key = defKey(token)
    if (!key || !/\p{L}/u.test(key) || nameKeys.has(key)) return
    const display = token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    const deckKey = resolveDeckKey(key)
    const card = deckKey ? cardByKey.get(deckKey) : undefined
    const def = defs.get(key)
    const si = layout.wordToSentence[wordIdx]
    const sentence = si != null ? sentences[si]?.trim() : undefined
    const sentenceTr = sentence ? story?.sentenceNotes?.[sentence]?.translation : undefined

    const word = def?.word || display
    const meaning = def?.meaning || card?.meaning || ''
    const roman = romanFor(word, def?.roman || card?.roman)
    const emoji = def?.emoji || card?.emoji

    // Patch newly-added unglossed words asynchronously so dragging never waits
    // for the network.
    const backfillMeaning = (cardId: number) => {
      if (meaning || !deck) return
      void defineWord({ deck, word: display, sentence })
        .then(async (res) => {
          const patch: Partial<Card> = { meaning: res.meaning }
          if (res.roman) patch.roman = res.roman
          if (res.emoji) patch.emoji = res.emoji
          await db.cards.update(cardId, patch)
          if (story?.id != null) {
            const rec = await db.stories.get(story.id)
            if (rec && !(rec.glossary ?? []).some((g) => defKey(g.word) === key)) {
              const glossary = [
                ...(rec.glossary ?? []),
                {
                  word: display,
                  meaning: res.meaning,
                  isNew: res.isContentWord,
                  roman: res.roman || undefined,
                  emoji: res.emoji || undefined,
                  root: res.root || undefined,
                  rootMeaning: res.rootMeaning || undefined,
                  band: bandOf(res.band),
                },
              ]
              await db.stories.update(story.id, { glossary })
              setStory((cur) => (cur && cur.id === story.id ? { ...cur, glossary } : cur))
            }
          }
        })
        .catch(() => {})
    }

    if (action === 'favorite') {
      if (card) {
        const prevFav = !!card.favorite
        const prevAt = card.favoritedAt
        await setCardFavorite([card.id], !prevFav)
        showTriageToast(card.word, prevFav ? 'Unstarred' : '★ Starred', async () => {
          await db.cards.update(card.id, { favorite: prevFav, favoritedAt: prevAt })
        })
      } else {
        const addedId = await addWord(word, meaning, 'inStudy', roman, emoji, sentence, sentenceTr, true)
        void recordWordTap(deckId, key)
        backfillMeaning(addedId)
        showTriageToast(word, 'Study + ★', async () => {
          await db.cards.delete(addedId)
        })
      }
      return
    }

    const label = action === 'known' ? 'Known' : action === 'inStudy' ? 'Studying' : 'Ignored'
    if (card) {
      if (statusOf(card) === action) return
      const prev = {
        known: card.known,
        ignored: card.ignored,
        auto: card.auto,
        statusAt: card.statusAt,
      }
      await setCardStatus([card.id], action)
      if (action === 'inStudy') void recordWordTap(deckId, key)
      showTriageToast(card.word, label, async () => {
        await db.cards.update(card.id, prev)
      })
    } else {
      const addedId = await addWord(word, meaning, action, roman, emoji, sentence, sentenceTr)
      if (action === 'inStudy') void recordWordTap(deckId, key)
      backfillMeaning(addedId)
      showTriageToast(word, label, async () => {
        await db.cards.delete(addedId)
      })
    }
  }

  /** Delegated press-and-drag handler on `.story-body` (1 listener for the
   *  whole chapter instead of thousands of per-word listeners). */
  function onBodyPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || marking || selected || !story) return
    const btn = (e.target as Element | null)?.closest<HTMLButtonElement>('.story-word')
    if (!btn) return
    const tok = btn.dataset.tok
    const wordIdx = Number(btn.dataset.wordIdx)
    if (!tok || !Number.isFinite(wordIdx) || wordIdx < 0) return
    const key = defKey(tok)
    if (!key || !/\p{L}/u.test(key) || nameKeys.has(key)) return

    const display = tok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    const si = layout.wordToSentence[wordIdx]
    const sentence = si != null ? sentences[si]?.trim() : undefined
    const rect = btn.getBoundingClientRect()
    const anchorX = rect.left + rect.width / 2
    const anchorY = rect.top + rect.height / 2
    const startX = e.clientX
    const startY = e.clientY
    const pointerId = e.pointerId
    const isTouch = e.pointerType === 'touch' || e.pointerType === 'pen'

    const deckKey = resolveDeckKey(key)
    const card = deckKey ? cardByKey.get(deckKey) : undefined
    const curStatus = card ? statusOf(card) : null
    const disabled = new Set<TriageAction>()
    if (curStatus === 'known') disabled.add('known')
    if (curStatus === 'inStudy') disabled.add('inStudy')
    if (curStatus === 'ignored') disabled.add('ignored')

    triageCleanupRef.current?.()

    let active = false
    let activeLayout: TriageLayout | null = null
    let currentAction: TriageAction | null = null
    let holdTimer = 0

    const openTriage = (px: number, py: number) => {
      if (active) return
      active = true
      suppressClickUntilRef.current = Date.now() + 600
      if (isTouch && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try {
          navigator.vibrate(10)
        } catch {
          // ignore vibrate restrictions
        }
      }
      activeLayout = computeTriageLayout(anchorX, anchorY, window.innerWidth, window.innerHeight)
      currentAction = hitTestTriage(px, py, activeLayout, disabled)
      setTriage({
        tok,
        display,
        key,
        wordIdx,
        sentence,
        layout: activeLayout,
        activeAction: currentAction,
      })
      if (!defs.get(key) && !card) {
        void lookupMissing(display, key, sentence)
      }
    }

    const cleanup = () => {
      if (holdTimer) {
        clearTimeout(holdTimer)
        holdTimer = 0
      }
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('touchmove', onTouchMove)
      if (triageCleanupRef.current === cleanup) triageCleanupRef.current = null
    }

    const onTouchMove = (te: TouchEvent) => {
      if (active && te.cancelable) te.preventDefault()
    }

    const onMove = (pe: PointerEvent) => {
      if (pe.pointerId !== pointerId) return
      const dist = Math.hypot(pe.clientX - startX, pe.clientY - startY)
      if (!active) {
        if (isTouch) {
          // Finger moved before hold completed — let native scrolling win.
          if (dist >= TRIAGE_TOUCH_SLOP_PX) cleanup()
        } else if (dist >= TRIAGE_MOUSE_DRAG_PX) {
          if (holdTimer) {
            clearTimeout(holdTimer)
            holdTimer = 0
          }
          openTriage(pe.clientX, pe.clientY)
        }
        return
      }
      if (!activeLayout) return
      const next = hitTestTriage(pe.clientX, pe.clientY, activeLayout, disabled)
      if (next !== currentAction) {
        currentAction = next
        if (next && isTouch && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          try {
            navigator.vibrate(6)
          } catch {
            // ignore
          }
        }
        setTriage((cur) => (cur ? { ...cur, activeAction: next } : cur))
      }
    }

    const onUp = (pe: PointerEvent) => {
      if (pe.pointerId !== pointerId) return
      const wasActive = active
      const chosen = currentAction
      cleanup()
      if (wasActive) {
        suppressClickUntilRef.current = Date.now() + 400
        setTriage(null)
        if (chosen) void commitTriageAction(tok, wordIdx, chosen)
      }
    }

    const onCancel = (pe: PointerEvent) => {
      if (pe.pointerId !== pointerId) return
      const wasActive = active
      cleanup()
      if (wasActive) {
        suppressClickUntilRef.current = Date.now() + 400
        setTriage(null)
      }
    }

    holdTimer = window.setTimeout(
      () => openTriage(startX, startY),
      isTouch ? TRIAGE_HOLD_MS : 150,
    )
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    if (isTouch) {
      window.addEventListener('touchmove', onTouchMove, { passive: false })
    }
    triageCleanupRef.current = cleanup
  }

  function onBodyContextMenu(e: React.MouseEvent<HTMLDivElement>) {
    if ((e.target as Element | null)?.closest('.story-word')) {
      e.preventDefault()
    }
  }

  function onBodyKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.metaKey || e.ctrlKey || e.altKey || marking || selected) return
    const btn = (e.target as Element | null)?.closest<HTMLButtonElement>('.story-word')
    if (!btn) return
    const k = e.key.toLowerCase()
    const action: TriageAction | null =
      k === 'k' ? 'known' : k === 's' ? 'inStudy' : k === 'i' ? 'ignored' : k === 'f' ? 'favorite' : null
    if (!action) return
    const tok = btn.dataset.tok
    const wordIdx = Number(btn.dataset.wordIdx)
    if (!tok || !Number.isFinite(wordIdx) || wordIdx < 0) return
    e.preventDefault()
    void commitTriageAction(tok, wordIdx, action)
  }

  /** Star or unstar a word from the story reader. If the word isn't in the deck
   *  yet, starring saves it into study as a favorite in one tap — zero friction. */
  async function toggleStoryFavorite(opts: {
    card?: Card
    word: string
    meaning?: string
    roman?: string
    emoji?: string
    example?: string
    exampleTranslation?: string
  }) {
    if (opts.card) {
      await setCardFavorite([opts.card.id], !opts.card.favorite)
      return
    }
    if (!opts.meaning?.trim()) return
    await addWord(
      opts.word,
      opts.meaning,
      'inStudy',
      opts.roman,
      opts.emoji,
      opts.example,
      opts.exampleTranslation,
      true,
    )
  }

  // Today's word-bank changes, for the header: words moved to known today,
  // and words that entered study today — added today, or moved back into
  // study today. Ignored words are not vocabulary and count as neither.
  const dayStart = startOfToday()
  const today = { known: 0, study: 0 }
  for (const c of cards ?? []) {
    const movedToday = (c.statusAt ?? 0) >= dayStart
    if (c.known) {
      if (movedToday) today.known++
    } else if (!c.ignored && (movedToday || c.createdAt >= dayStart)) today.study++
  }

  // Words whose status the reader changed while this story was open — marked
  // known, or put into study (a word added from the story counts as both new
  // and changed). Ignored words are left out: they are not vocabulary.
  const marked = story
    ? (cards ?? []).filter((c) => {
        const now = statusOf(c)
        return now !== 'ignored' && baselineStatus.get(defKey(c.word)) !== now
      })
    : []
  const markedKnown = marked.filter((c) => c.known)
  const markedStudy = marked.filter((c) => !c.known)

  // Words worth surfacing under the story. The glossary now holds EVERY word
  // (function words included), so require the model's content-word isNew flag —
  // otherwise "ke", "dan" etc. would flood the list — and still drop anything
  // already in the deck when the story was opened.
  const newWords = (story?.glossary ?? []).filter((g) => {
    if (!g.isNew) return false
    // Names aren't vocabulary — keep them off the chips.
    if (nameKeys.has(defKey(g.word))) return false
    // Drop words whose surface form OR morphological root was already in the
    // bank when the story opened (e.g. "menjawab" when "jawab" is known).
    return !rootCandidates(defKey(g.word), langCode).some((c) => baselineKeys.has(c))
  })

  // Distinct highlighted new words still remaining in the open text, so the
  // reader can mark all remaining basic words as known in one tap.
  const remainingNew = (() => {
    const seen = new Set<string>()
    const out: { key: string; word: string }[] = []
    for (const row of layout.rows) {
      for (const t of row) {
        if (t.wordIdx < 0) continue
        const key = defKey(t.tok)
        if (!key || seen.has(key) || !definable(key, langCode) || nameKeys.has(key)) continue
        if (!isNewWord(key)) continue
        seen.add(key)
        out.push({ key, word: t.tok })
      }
    }
    return out
  })()

  async function markRemainingKnown() {
    const toAdd = remainingNew.filter((item) => !deckKeys.has(item.key))
    if (toAdd.length === 0) return
    if (
      !confirm(
        `Mark ${toAdd.length} remaining highlighted ${toAdd.length === 1 ? 'word' : 'words'} as known? They’ll be added to your deck as known and stop showing as new.`,
      )
    )
      return
    const rows = toAdd.map(({ key, word }) => {
      const def = defs.get(key)
      return {
        deckId,
        word: def?.word || word,
        meaning: def?.meaning || '',
        example: '',
        roman: def?.roman || undefined,
        emoji: def?.emoji || undefined,
        ...newCardDefaults(),
        ...statusPatch('known'),
      }
    })
    await db.cards.bulkAdd(rows)
  }

  // Header stats for the open story. Counted from the tokenized layout (so
  // spaceless scripts like Thai count words, not phrases). "new" counts the
  // distinct highlighted words — names excluded — straight from the text, so
  // it always matches what's highlighted regardless of glossary completeness.
  const uniqueKeys = new Set(
    layout.rows.flatMap((row) => row.filter((t) => t.wordIdx >= 0).map((t) => defKey(t.tok))),
  )
  // How much of the word bank this story actually put in front of you. Counted
  // through resolveDeckKey, so an inflected form in the text ("menjawab")
  // credits the card it belongs to ("jawab") rather than missing it. Ignored
  // words aren't vocabulary and are out of both halves of the fraction.
  const deckKeysMet = new Set(
    [...uniqueKeys].map((k) => resolveDeckKey(k)).filter((k): k is string => k !== null),
  )
  const bankUsed = [...deckKeysMet].filter((k) => bankKeys.has(k)).length
  // Every running word sorted the way the text paints it — known words as
  // prose, words in study in their colour, words not in the bank as new —
  // so the bar above the story and the story itself tell the same story.
  // Names, ignored words and bare numerals are nobody's vocabulary and stay
  // out of both halves of every share.
  const cov = coverage(
    layout.rows.flatMap((row) => row.filter((t) => t.wordIdx >= 0).map((t) => defKey(t.tok))),
    (key): WordKind => {
      if (!definable(key, langCode) || nameKeys.has(key)) return 'skip'
      const deckKey = resolveDeckKey(key)
      if (deckKey === null) return 'new'
      const card = cardByKey.get(deckKey)
      if (!card || card.ignored) return 'skip'
      return inRotation(card) ? 'learning' : 'known'
    },
  )
  const covShares = coverageShares(cov)
  const covLevel = difficulty(cov)
  // The words this story was built around because the reader keeps failing
  // them — how many of them actually made it into the text.
  const troubleMet = (story?.focusWords ?? []).filter((w) => {
    const k = resolveDeckKey(defKey(w))
    return k !== null && deckKeysMet.has(k)
  })
  const sentenceCount = layout.rows.filter((row) => row.some((t) => t.wordIdx >= 0)).length
  const stats = {
    words: layout.wordCount,
    unique: uniqueKeys.size,
    perSentence: sentenceCount > 0 ? Math.round(layout.wordCount / sentenceCount) : 0,
    readMin: Math.max(1, Math.round(layout.wordCount / 130)),
    bankUsed,
    bankTotal: bankKeys.size,
    // Rounded to a whole percent, but never down to a bare "0%" when the story
    // did cover something — on a big bank that reads as "none of it", which is
    // a lie. Floors at 1% instead.
    bankPct:
      bankUsed === 0
        ? 0
        : Math.max(1, Math.round((bankUsed / Math.max(1, bankKeys.size)) * 100)),
  }

  // Ruby romanization: available when the glossary carries romanizations
  // or for Chinese (where offline pinyin covers every word); shown per storyRoman.
  const hasRoman = langCode === 'zh' || (story?.glossary ?? []).some((g) => g.roman)
  const romanMode = settings.storyRoman
  /** A gloss short enough to sit above a word: the first sense only, and
   *  cut before it becomes a caption. */
  const microGloss = (meaning: string | undefined): string | undefined => {
    if (!meaning) return undefined
    const first = meaning.split(/[;,(]/)[0].replace(/^(to|a|an|the)\s+/i, '').trim()
    if (!first) return undefined
    return first.length > 22 ? `${first.slice(0, 20).trimEnd()}…` : first
  }
  // The emoji toggle only earns a place in the bar when this story has
  // pictures to show — from its own glossary, or from the cards its in-study
  // words belong to.
  const hasEmoji =
    (story?.glossary ?? []).some((g) => g.emoji) || (cards ?? []).some((c) => c.emoji)
  const showEmoji = settings.storyEmoji
  const moreOpen = settings.storyMoreOpen
  const progressPct = Math.round(progress * 100)
  // Where the saved marker sits along the story, as a tick on the progress bar.
  const bookmarkPct =
    story?.bookmark != null && layout.wordCount > 0
      ? Math.min(100, Math.round(((story.bookmark + 1) / layout.wordCount) * 100))
      : null
  const thumbSetting: StoryThumb = settings.storyThumb ?? 'off'
  const thumb = isPhone && thumbSetting !== 'off' ? thumbSetting : null
  function cycleThumb() {
    const next: StoryThumb =
      thumbSetting === 'off' ? 'right' : thumbSetting === 'right' ? 'left' : 'off'
    saveSettings({ storyThumb: next })
  }
  function cycleGlossMode() {
    const next: StoryGloss = glossMode === 'off' ? 'first' : glossMode === 'first' ? 'all' : 'off'
    saveSettings({ storyGloss: next })
  }
  function cycleRomanMode() {
    const next = romanMode === 'off' ? 'new' : romanMode === 'new' ? 'all' : 'off'
    saveSettings({ storyRoman: next })
  }

  // Resolve through the same roots the highlighting uses, not an exact match.
  // On an exact match only, an inflected form of a word you own ("menjawab"
  // when "jawab" is carded) rendered as plain prose — correctly — but the sheet
  // found no card and offered to add it, so the text and the sheet disagreed
  // about whether you already knew it.
  const selectedCard = selected
    ? (() => {
        const key = defKey(selected.word)
        const deckKey = resolveDeckKey(key)
        return deckKey ? cardByKey.get(deckKey) : undefined
      })()
    : undefined
  const selectedInDeck = !!selectedCard
  const selectedRoman = selected
    ? romanFor(selected.word, selected.roman || selectedCard?.roman)
    : undefined
  // What the stories say about the tapped word: how many the reader has met
  // it in before this one. Names are left out — meeting "Rina" five times is
  // not vocabulary.
  const selectedSeen =
    selected && !selected.isName ? (encounters.get(defKey(selected.word))?.seen ?? 0) : null
  // How common the tapped word is. With the common-words list loaded this is
  // its counted place there — the same number the Common words page shows —
  // and a word the list does not reach is past its end. Without the list
  // (another language, or still loading) it is the dictionary's own estimate.
  const selectedFreq = ((): { band: number; label: string; hint: string } | undefined => {
    if (!selected || selected.isName) return undefined
    if (langCode === 'zh' && zhFreq) {
      if (selected.loading || selected.failed) return undefined
      const info = zhRankInfo(zhFreq, selected.word)
      if (info) return info
    }
    if (commonEntries.length > 0) {
      if (selected.loading || selected.failed) return undefined
      const hit = rankOf(commonIndex, selected.word, langCode, selected.root)
      const size = commonEntries.length.toLocaleString('en-US')
      if (!hit)
        return { band: 5, label: `${size}+`, hint: `Not among the ${size} most common words` }
      const place = `${ordinal(hit.rank)} most common word`
      return hit.via === 'word'
        ? {
            band: rankBand(hit.rank),
            label: `#${hit.rank.toLocaleString('en-US')}`,
            hint:
              defKey(hit.word) === defKey(selected.word)
                ? place
                : `${place}, counted with “${hit.word}”`,
          }
        : {
            band: rankBand(hit.rank),
            label: `root #${hit.rank.toLocaleString('en-US')}`,
            hint: `Built on “${hit.word}”, the ${place}. This form is not listed on its own.`,
          }
    }
    return selected.band ? FREQ_BANDS.find((b) => b.band === selected.band) : undefined
  })()
  // A word the reader has had to look up five times is a leech — the normal
  // route is not working for it, and it is offered a mnemonic. Once made,
  // the mnemonic shows whatever the count.
  const LEECH_TAPS = 5
  const selectedKey = selected ? defKey(selected.word) : ''
  const selectedSentenceKey = selected?.sentence?.trim() ?? ''
  const selectedSentenceNote = selectedSentenceKey
    ? story?.sentenceNotes?.[selectedSentenceKey]
    : undefined
  const selectedMnemonic = selected ? mnemonicFor.get(selectedKey) : undefined
  const selectedIsLeech =
    !!selected && !selected.isName && (tapCount.get(selectedKey) ?? 0) >= LEECH_TAPS
  // The affixes standing between the root and the word in front of you. Read
  // off the model's root rather than guessed from the word, so a word that
  // merely looks affixed ("bulan", "punya") explains nothing at all.
  const selectedAffixes = selected?.root
    ? explainAffixes(selected.word, selected.root, langCode)
    : []
  // Other words in the deck built on the same root — makanan and dimakan for
  // makan — so a word is met with the family it belongs to. The root is the
  // model's when it gave one, else the card the word resolves to; the word's
  // own card and the root's are left out, since the lines above name them.
  const selectedOwn = selected ? resolveDeckKey(selectedKey) : null
  const selectedRoot =
    selected && !selected.isName
      ? selected.root
        ? defKey(selected.root)
        : (selectedOwn ?? selectedKey)
      : null
  const selectedFamily = (() => {
    const root = selectedRoot
    if (!root || root.length < 3) return []
    const skip = new Set([selectedKey, root, selectedOwn])
    return familyIndex
      .filter((f) => f.stems.has(root) && !skip.has(f.key))
      .slice(0, 6)
      .map((f) => f.card)
  })()
  // How often the tapped word comes up in this story: a word met five times
  // here is worth learning now.
  const selectedHere = selected ? (storyCounts.get(selectedKey) ?? 0) : 0
  // Whether the pop-up has anything beyond the word and its meaning — what
  // the one-handed panel folds behind "More".
  const selectedHasExtras =
    !!selected &&
    ((!!selected.root && defKey(selected.root) !== defKey(selected.word)) ||
      (selectedSeen != null && !selected.loading && !selected.failed) ||
      !!selectedMnemonic ||
      (selectedIsLeech && !selected.loading && !selected.failed) ||
      selectedAffixes.length > 0)

  const selectedHanChars =
    langCode === 'zh' && selected && !selected.loading && !selected.failed
      ? extractHanChars(selected.word)
      : []
  const activeChar =
    sheetPage > 0 && sheetPage <= selectedHanChars.length ? selectedHanChars[sheetPage - 1] : null
  const activeCharInfo =
    activeChar && charInfoVer >= 0 ? getCachedZhChar(activeChar, native) : undefined
  const activeCharCard = activeChar ? cardByKey.get(activeChar) : undefined
  const activeCharGlossary = activeChar ? story?.glossary?.find((g) => defKey(g.word) === activeChar) : undefined
  const activeCharRank = activeChar && zhFreq ? zhRankInfo(zhFreq, activeChar) : null
  const activeCharPinyin = activeChar
    ? activeCharInfo?.pinyin || romanFor(activeChar, activeCharCard?.roman ?? activeCharGlossary?.roman)
    : undefined
  const activeCharMeaning =
    activeCharInfo?.meaning || activeCharCard?.meaning || activeCharGlossary?.meaning || ''
  const activeCharRelated = activeChar
    ? findRelatedWords(activeChar, selectedKey, cards ?? [], story?.glossary ?? [])
    : []

  // The open story's place in its thread: what came before (for the recap) and
  // whether a next part already exists (which the reader gets a link to).
  const chainGroup = story ? threads.find((t) => t.root.id === (story.parentId ?? story.id)) : null
  const chain = chainGroup ? [chainGroup.root, ...chainGroup.parts] : story ? [story] : []
  const chainIdx = story ? chain.findIndex((s) => s.id === story.id) : -1
  const prevPart = chainIdx > 0 ? chain[chainIdx - 1] : null
  const nextPart = chainIdx >= 0 && chainIdx < chain.length - 1 ? chain[chainIdx + 1] : null
  const rootNovel = chain[0]?.novel
  const isNovel = !!rootNovel

  // The English cast briefing shown above a continuation. For V2 novels,
  // read spoiler-free bios from the canon cast; for Learn / V1, use previous bible.
  const cast = isNovel && chainIdx > 0
    ? rootNovel.cast.map((c) => ({ name: c.name, role: c.role, bio: c.publicBio }))
    : (prevPart?.bible?.cast ?? [])
        .filter((c) => c.name?.trim())
        .map((c) => ({ name: c.name, role: c.role, bio: c.wants ? `Wants ${c.wants}` : '' }))

  // The form's mode: a continuation is whatever its thread is.
  const contRootId = continuing ? (continuing.parentId ?? continuing.id) : null
  const contThread = (savedStories ?? [])
    .filter((s) => s.id === contRootId || s.parentId === contRootId)
    .sort((a, b) => a.createdAt - b.createdAt)
  const contRoot = contThread.find((s) => s.id === contRootId)
  const formKind: StoryKind = continuing ? (contRoot?.kind ?? 'story') : kind
  const formFormat: StoryFormat = continuing ? (contRoot?.novel?.format ?? 'prose') : format
  const formRegister: StoryRegister = continuing
    ? (contRoot?.register ?? 'standard')
    : settings.storyRegister
  const shownRegister: StoryRegister =
    formKind === 'story' && formFormat === 'script'
      ? effectiveRegister(formRegister, 'script')
      : formRegister
  const isNovelCont = !!(continuing && contRoot?.novel)
  const nextChapterNum = contRoot?.novel ? contThread.length + 1 : 1
  const nextInPlan = contRoot?.outline?.[contThread.length]
  // The open part's plan, read off its thread's root.
  const plan = story?.kind === 'learn' ? chain[0]?.outline : undefined
  const canPrepareNext = isNovel && !nextPart && chainIdx + 1 < rootNovel!.totalChapters
  const prepForThis = prep && chain[0]?.id === prep.rootId ? prep : null
  const isPreparingThis = !!(prepForThis && !prepForThis.error)

  // A story/novel needs a bank; Learn needs a bank + topic; Dialogue and Paste work even on an empty bank.
  const canRun =
    formKind === 'paste'
      ? pasteText.trim() !== ''
      : formKind === 'dialogue'
        ? topic.trim() !== ''
        : bankSize > 0 && (formKind !== 'learn' || continuing !== null || topic.trim() !== '')

  const traceList = steps.length > 0 && (
    <ul className="story-trace">
      {steps.map((s) => {
        const running = s.ms == null
        const detail = [
          s.error ?? s.detail,
          (s.meta?.passes ?? 1) > 1 ? `${s.meta!.passes} passes` : null,
          tokens(s.meta?.outputTokens, 'out'),
          tokens(s.meta?.thoughtTokens, 'thought'),
        ]
          .filter(Boolean)
          .join(' · ')
        return (
          <li
            key={s.key}
            className={s.ok === false ? 'failed' : running ? 'active' : 'done'}
            title={s.meta?.model ? `${s.meta.model} · ${JSON.stringify(s.meta.thinking)}` : undefined}
          >
            <span className="trace-mark" aria-hidden="true">
              {s.ok === false ? '×' : running ? '›' : '✓'}
            </span>
            <span className="trace-label">{s.label}</span>
            <span className="trace-time">{secs(running ? now - s.startedAt : s.ms!)}</span>
            {detail && <span className="trace-detail">{detail}</span>}
          </li>
        )
      })}
      {!loading && (
        <li className="total">
          <span className="trace-mark" aria-hidden="true" />
          <span className="trace-label">Total</span>
          <span className="trace-time">
            {secs(Math.max(...steps.map((s) => s.startedAt + (s.ms ?? 0))) - steps[0].startedAt)}
          </span>
        </li>
      )}
    </ul>
  )

  // Today's reading in one compact line. In the page head on the form and the
  // list; in the reader it moves into the sticky bar, so it stays in view
  // while the story scrolls.
  const todayLine = (
    <span
      className="read-today"
      title={`Today: ${timer.todayWords.toLocaleString()} story words read · ${today.known} words marked known · ${today.study} words put into study · ${formatDuration(timer.todaySecs)} reading`}
    >
      <span className="rt-label">Today</span>
      <span>
        <b>{timer.todayWords.toLocaleString()}</b> words
      </span>
      <span className="rt-known">
        <b>+{today.known}</b> known
      </span>
      <span className="rt-study">
        <b>+{today.study}</b> studying
      </span>
      {story ? (
        // In the reader the clock is also its pause button, and shows auto-idle/suspended states.
        <button
          className={`rt-clock${timer.paused ? ' paused' : timer.suspended || timer.idle ? ' idle' : ''}`}
          onClick={timer.togglePause}
          aria-pressed={timer.paused}
          title={
            timer.paused
              ? 'Clock paused — tap to start it again'
              : timer.suspended
                ? 'Clock paused while viewing translation, word family, mnemonic, or generating'
                : timer.idle
                  ? 'Auto-paused after 1 min without activity (kept 20s) — scroll or tap to resume'
                  : 'Pause the reading clock'
          }
          aria-label={timer.paused || timer.idle ? 'Resume the reading clock' : 'Pause the reading clock'}
        >
          <Icon name={timer.paused || timer.idle || timer.suspended ? 'play' : 'pause'} />{' '}
          <b>{formatDuration(timer.todaySecs)}</b>
          {timer.paused ? (
            <span className="rt-paused">paused</span>
          ) : timer.suspended ? (
            <span className="rt-paused">paused</span>
          ) : timer.idle ? (
            <span className="rt-paused">idle</span>
          ) : null}
        </button>
      ) : (
        <span>
          <Icon name="clock" /> <b>{formatDuration(timer.todaySecs)}</b>
        </span>
      )}
    </span>
  )

  return (
    <>
      <div className={`page-head${story ? ' is-reading' : ''}`}>
        <h1>
          {story
            ? story.kind === 'dialogue'
              ? 'Dialogue'
              : story.kind === 'paste'
                ? 'Read'
                : 'Story'
            : !continuing && kind === 'dialogue'
              ? 'Dialogue'
              : !continuing && kind === 'paste'
                ? 'Read'
                : 'Story'}
        </h1>
        <span className="sub">
          {deck.name} ·{' '}
          {bankSize > 0 ? `built from your ${bankSize} ${bankSize === 1 ? 'word' : 'words'}` : 'no cards yet'}
        </span>
        {story === null && todayLine}
      </div>

      {story === null ? (
        <>
          <div className="story-form">
            {continuing ? (
              <>
                <div className="continue-banner">
                  <span>
                    {isNovelCont
                      ? `Continuing “${contRoot!.novel!.bookTitle}” — Chapter ${nextChapterNum} of ${contRoot!.novel!.totalChapters}`
                      : `Continuing “${continuing.title}”`}
                  </span>
                  <button
                    className="btn ghost small"
                    title="Start something new instead"
                    onClick={() => {
                      setContinuing(null)
                      setDirection('')
                    }}
                  >
                    ✕
                  </button>
                </div>
                {isNovelCont && (continuing.ledger?.chronicle.at(-1) ?? continuing.bible?.logline) && (
                  <p className="story-previously">
                    <b>Previously</b>{' '}
                    {continuing.ledger?.chronicle.at(-1) ?? continuing.bible?.logline}
                  </p>
                )}
                {formKind === 'learn' && nextInPlan && (
                  <p className="note">
                    Next in the series: <b>{planTitle(nextInPlan)}</b>
                  </p>
                )}
                <div className="field">
                  <label htmlFor="story-direction">
                    {formKind === 'learn'
                      ? 'Anything this part should cover? (optional)'
                      : 'Note to the author (optional)'}
                  </label>
                  <textarea
                    id="story-direction"
                    autoFocus
                    value={direction}
                    onChange={(e) => setDirection(e.target.value)}
                    placeholder={
                      formKind === 'learn'
                        ? 'e.g. more about the people who lived through it'
                        : 'e.g. slow down for a quiet conversation · spend more time with Ibu'
                    }
                  />
                </div>
              </>
            ) : pitchBlueprint ? (
              <div className="novel-pitch">
                <div className="novel-pitch-meta">
                  {pitchBlueprint.totalChapters === 1
                    ? 'Short story pitch'
                    : `${pitchBlueprint.totalChapters}-chapter novel pitch`}
                  {' · '}
                  {pitchBlueprint.format === 'script' ? 'Script' : 'Prose'}
                  {' · '}
                  {registerLabel(effectiveRegister(settings.storyRegister, pitchBlueprint.format ?? 'prose'))}
                  {' · ~'}
                  {length.toLocaleString()} words/ch
                  {pitchBlueprint.format !== 'script' && (
                    <>
                      {' · '}
                      {pitchBlueprint.pov === 'first'
                        ? `1st person (${pitchBlueprint.narratorName})`
                        : '3rd person'}
                    </>
                  )}
                </div>
                <h2 className="novel-pitch-title">{pitchBlueprint.bookTitle}</h2>
                <p className="novel-pitch-blurb">{pitchBlueprint.blurb}</p>
                <dl className="novel-pitch-facts">
                  <div>
                    <dt>Setting</dt>
                    <dd>{pitchBlueprint.setting}</dd>
                  </div>
                  <div>
                    <dt>Tone</dt>
                    <dd>{pitchBlueprint.tone}</dd>
                  </div>
                </dl>
                <div className="eyebrow">Cast</div>
                <ul className="novel-pitch-cast">
                  {pitchBlueprint.cast.map((c) => (
                    <li key={c.name}>
                      <div>
                        <b>{c.name}</b> <span className="novel-pitch-role">({c.role})</span> —{' '}
                        {c.publicBio}
                      </div>
                      <div className="novel-pitch-voice">Voice: {c.voice}</div>
                    </li>
                  ))}
                </ul>
                <div className="field">
                  <label htmlFor="pitch-feedback">Ask for tweaks before Chapter 1 (optional)</label>
                  <textarea
                    id="pitch-feedback"
                    value={pitchFeedback}
                    onChange={(e) => setPitchFeedback(e.target.value)}
                    placeholder="e.g. set it in Bandung · make the sister older · keep the tone warmer"
                  />
                  {pitchFeedback.trim() && (
                    <div className="novel-pitch-revise">
                      <button
                        className="btn small"
                        onClick={revisePitch}
                        disabled={loading}
                      >
                        {loading ? 'Revising…' : 'Revise pitch'}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div className="field">
                  <label>Kind</label>
                  <div className="seg-control">
                    <button
                      type="button"
                      className={kind === 'story' ? 'on' : ''}
                      title="A planned novel or short story with real character arcs"
                      onClick={() => setKind('story')}
                    >
                      Novel
                    </button>
                    <button
                      type="button"
                      className={kind === 'learn' ? 'on' : ''}
                      title="A real topic, explained in a short series"
                      onClick={() => setKind('learn')}
                    >
                      Learn
                    </button>
                    <button
                      type="button"
                      className={kind === 'dialogue' ? 'on' : ''}
                      title="A realistic spoken dialogue for a real-life situation"
                      onClick={() => setKind('dialogue')}
                    >
                      Dialogue
                    </button>
                    <button
                      type="button"
                      className={kind === 'paste' ? 'on' : ''}
                      title="Paste any real text to read with Flashy’s dictionary and pinyin"
                      onClick={() => setKind('paste')}
                    >
                      Paste
                    </button>
                  </div>
                </div>
                {kind === 'story' && (
                  <>
                    <div className="field">
                      <label>Format</label>
                      <div className="seg-control">
                        <button
                          type="button"
                          className={format === 'script' ? 'on' : ''}
                          title="Pure spoken dialogue script — everyday talk, no descriptive narration"
                          onClick={() => saveSettings({ storyFormat: 'script' })}
                        >
                          Script
                        </button>
                        <button
                          type="button"
                          className={format === 'prose' ? 'on' : ''}
                          title="Traditional novel prose with narration and dialogue"
                          onClick={() => saveSettings({ storyFormat: 'prose' })}
                        >
                          Prose
                        </button>
                      </div>
                      <p className="note">
                        {format === 'script'
                          ? 'Pure spoken dialogue — [Scene] headers + Name: turns, built for everyday small talk.'
                          : 'Traditional story prose with scene narration and quoted dialogue.'}
                      </p>
                    </div>
                    <div className="field">
                      <label>Chapters</label>
                      <div className="seg-control">
                        {CHAPTER_PRESETS.map((n) => (
                          <button
                            key={n}
                            type="button"
                            className={chapters === n ? 'on' : ''}
                            title={n === 1 ? 'A single self-contained short story' : `A ${n}-chapter novel`}
                            onClick={() => saveSettings({ storyChapters: n })}
                          >
                            {n === 1 ? 'Short story' : `${n} ch`}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="field">
                      <label>Vibe</label>
                      <div className="vibe-chips">
                        {NOVEL_VIBES.map((v) => (
                          <button
                            key={v.id}
                            type="button"
                            className={`vibe-chip${vibe === v.id ? ' on' : ''}`}
                            title={v.hint}
                            onClick={() => saveSettings({ storyVibe: v.id })}
                          >
                            {v.label}
                          </button>
                        ))}
                      </div>
                      <p className="note">{NOVEL_VIBES.find((v) => v.id === vibe)?.hint}</p>
                    </div>
                  </>
                )}
                {kind === 'paste' ? (
                  <>
                    <div className="field">
                      <label htmlFor="paste-title">Title (optional)</label>
                      <input
                        id="paste-title"
                        value={pasteTitle}
                        onChange={(e) => setPasteTitle(e.target.value)}
                        placeholder="e.g. WeChat thread, Xiaohongshu post, menu"
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="paste-text">Text to read</label>
                      <textarea
                        id="paste-text"
                        className="paste-textarea"
                        autoFocus
                        rows={8}
                        value={pasteText}
                        onChange={(e) => setPasteText(e.target.value)}
                        placeholder={`Paste any ${deck.language} text here — ${langCode === 'zh' ? 'WeChat messages, Xiaohongshu posts' : 'messages, emails'}, articles, menus…`}
                      />
                    </div>
                  </>
                ) : (
                  <div className="field">
                    <label htmlFor="story-topic">
                      {kind === 'learn'
                        ? 'What do you want to learn about?'
                        : kind === 'dialogue'
                          ? 'Situation / topic'
                          : 'Premise / topic (optional)'}
                    </label>
                    <input
                      id="story-topic"
                      autoFocus
                      value={topic}
                      onChange={(e) => setTopic(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && !loading && canRun && run()}
                      placeholder={
                        kind === 'learn'
                          ? langCode === 'en'
                            ? 'e.g. the history of London, how inflation works'
                            : 'e.g. the history of Indonesia, how inflation works'
                          : kind === 'dialogue'
                            ? langCode === 'zh'
                              ? 'e.g. going to the hospital for a checkup, negotiating a gym membership'
                              : 'e.g. negotiating a gym membership, going to a clinic'
                            : langCode === 'en'
                              ? 'e.g. two sisters inherit their father’s failing café in Bristol'
                              : 'e.g. two siblings inherit their late father’s failing warung in Yogyakarta'
                      }
                    />
                  </div>
                )}
                {kind === 'dialogue' && (
                  <>
                    <div className="field">
                      <label htmlFor="dialogue-target-word">Words to weave in (optional)</label>
                      {dialogueWords.length > 0 && (
                        <div className="dialogue-target-chips">
                          {dialogueWords.map((w) => (
                            <span key={w} className="chip">
                              {w}
                              <button
                                type="button"
                                title={`Remove ${w}`}
                                onClick={() =>
                                  setDialogueWords((prev) => prev.filter((x) => x !== w))
                                }
                              >
                                ×
                              </button>
                            </span>
                          ))}
                          <button
                            type="button"
                            className="btn ghost small"
                            onClick={() => setDialogueWords([])}
                          >
                            Clear
                          </button>
                        </div>
                      )}
                      <div className="dialogue-word-add">
                        <input
                          id="dialogue-target-word"
                          value={dialogueWordInput}
                          onChange={(e) => setDialogueWordInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              const w = dialogueWordInput.trim()
                              if (w && !dialogueWords.includes(w)) {
                                setDialogueWords((prev) => [...prev, w])
                              }
                              setDialogueWordInput('')
                            }
                          }}
                          placeholder="Add a word or phrase and press Enter…"
                        />
                        <button
                          type="button"
                          className="btn small"
                          disabled={!dialogueWordInput.trim()}
                          onClick={() => {
                            const w = dialogueWordInput.trim()
                            if (w && !dialogueWords.includes(w)) {
                              setDialogueWords((prev) => [...prev, w])
                            }
                            setDialogueWordInput('')
                          }}
                        >
                          Add
                        </button>
                      </div>
                    </div>
                    <div className="field">
                      <label htmlFor="dialogue-length">
                        Length · about {dialogueLength.toLocaleString()} words
                      </label>
                      <input
                        id="dialogue-length"
                        type="range"
                        min={200}
                        max={1200}
                        step={100}
                        value={dialogueLength}
                        onChange={(e) => setDialogueLength(Number(e.target.value))}
                      />
                    </div>
                    <div className="field">
                      <label>Spoken level</label>
                      <div className="seg-control">
                        {DIALOGUE_LEVELS.map((l) => (
                          <button
                            key={l.id}
                            type="button"
                            className={dialogueLevel === l.id ? 'on' : ''}
                            title={l.hint}
                            onClick={() => setDialogueLevel(l.id)}
                          >
                            {langCode === 'zh' ? l.zhLabel : l.label}
                          </button>
                        ))}
                      </div>
                      <p className="note">
                        {(DIALOGUE_LEVELS.find((l) => l.id === dialogueLevel) ?? DIALOGUE_LEVELS[1])
                          .hint}
                      </p>
                    </div>
                  </>
                )}
              </>
            )}
            {!pitchBlueprint && formKind !== 'dialogue' && formKind !== 'paste' && (
              <>
                <div className="field">
                  <label htmlFor="story-length">
                    {formKind === 'learn' ? 'Length' : 'Chapter length'} · about{' '}
                    {length.toLocaleString()} words
                  </label>
                  <input
                    id="story-length"
                    type="range"
                    min={200}
                    max={3000}
                    step={100}
                    value={length}
                    onChange={(e) => saveSettings({ storyLength: Number(e.target.value) })}
                  />
                </div>
                {!continuing && (
                  <div className="field">
                    <label>Speech</label>
                    <div className="seg-control">
                      <button
                        type="button"
                        className={shownRegister === 'casual' ? 'on' : ''}
                        title="The way people actually talk to each other"
                        onClick={() => saveSettings({ storyRegister: 'casual' })}
                      >
                        Casual
                      </button>
                      <button
                        type="button"
                        className={shownRegister === 'standard' ? 'on' : ''}
                        title="Plain everyday language, as a textbook teaches it"
                        onClick={() => saveSettings({ storyRegister: 'standard' })}
                      >
                        Standard
                      </button>
                      {!(formKind === 'story' && formFormat === 'script') && (
                        <button
                          type="button"
                          className={shownRegister === 'friend' ? 'on' : ''}
                          title="Told out loud by someone in the story, casual from the first word to the last"
                          onClick={() => saveSettings({ storyRegister: 'friend' })}
                        >
                          Told by a friend
                        </button>
                      )}
                    </div>
                    <p className="note">
                      {shownRegister === 'friend'
                        ? formKind === 'learn'
                          ? 'Explained out loud, the way a friend would, in the words people really use.'
                          : langCode === 'id'
                            ? 'Someone in the story tells it to you out loud — “Jadi gini ceritanya…” — so every line, not just the talk, is how people really speak.'
                            : 'Someone in the story tells it to you out loud, so every line, not just the talk, is how people really speak.'
                        : shownRegister === 'casual'
                          ? langCode === 'id'
                            ? formKind === 'story' && formFormat === 'script'
                              ? 'Everyday spoken Indonesian & small talk — nggak, udah, aja, kok, sih, pesen, mampir, nitip — zero textbook stiffness.'
                              : 'How people really talk — nggak, udah, kok, sih, Kak — each character with their own voice.'
                            : langCode === 'en'
                              ? 'How people really talk — I’m, don’t, gonna, find out, no worries — each character with their own voice.'
                              : 'How people really talk to each other, with distinct character voices.'
                          : 'Plain everyday language, as a textbook teaches it.'}
                    </p>
                  </div>
                )}
              </>
            )}
            {(!pitchBlueprint ? (continuing || formKind === 'learn') : true) && (
              <div className="field">
                <label>Difficulty</label>
                <div className="seg-control">
                  {VOCAB_BANDS.map((b) => (
                    <button
                      key={b.level}
                      type="button"
                      className={vocabLevel === b.level ? 'on' : ''}
                      title={b.hint}
                      onClick={() => setVocabLevel(b.level)}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
                <p className="note">
                  {bandFor(vocabLevel).hint} Written from the ~
                  {bandFor(vocabLevel).commonWords} most common words of {deck.language}
                  {formKind === 'learn'
                    ? `, with some of the words you're learning woven in.`
                    : `; plot and natural dialogue always come first.`}
                </p>
              </div>
            )}
            {!pitchBlueprint && (
              <p className="note">
                {continuing
                  ? formKind === 'learn'
                    ? `Writes the next part of the series, building on what it has covered.`
                    : `Plans the chapter’s scenes against the story ledger, then writes it in ${deck.language}.`
                  : formKind === 'paste'
                    ? `Opens your pasted ${deck.language} text in the reader and builds its translation and glossary in the background.`
                    : formKind === 'dialogue'
                      ? `Writes a realistic spoken dialogue with real-life pushback and hiccups in ${deck.language}.`
                      : formKind === 'learn'
                        ? `Plans a short series on the topic, then explains the first part in casual, everyday ${deck.language}, weaving in words you're learning.`
                        : `Designs the full story cast, arcs, and chapter roadmap first, letting you preview the spoiler-free pitch before Chapter 1.`}{' '}
                Tap any word while reading for its meaning.
              </p>
            )}
            {focusWords.length > 0 && (pitchBlueprint || continuing || formKind === 'learn') && (
              <p className="note">
                {formKind === 'learn'
                  ? `Weaving in ${focusWords.length} words you keep forgetting — `
                  : `Optional study words (up to 8, woven in only where natural) — `}
                <b>{focusWords.join(', ')}</b>.
              </p>
            )}
            {formKind === 'learn' && commonEntries.length > 0 && (
              <p className="note">
                Also slips in a few of the commonest words you haven’t met yet.
              </p>
            )}
            {traceList}
            {error && <p className="note error-note">{error}</p>}
            <div className="story-form-actions">
              {formKind !== 'paste' && (
                <button
                  className="btn ghost"
                  onClick={showPrompt}
                  disabled={loading || !canRun}
                  title="See the exact instructions that would be sent, without sending anything"
                >
                  See prompt
                </button>
              )}
              {pitchBlueprint ? (
                <button
                  className="btn ghost"
                  disabled={loading}
                  onClick={() => {
                    setPitchBlueprint(null)
                    setPitchFeedback('')
                    setSteps([])
                    setError('')
                  }}
                >
                  ← Back
                </button>
              ) : (
                <button className="btn ghost" onClick={onExit}>
                  Cancel
                </button>
              )}
              <button
                className="btn accent"
                onClick={() => run()}
                disabled={loading || !canRun}
              >
                {loading
                  ? `${steps.find((s) => s.ms == null)?.label ?? 'Starting'}…`
                  : formKind === 'paste'
                    ? '✦ Open in reader'
                    : formKind === 'dialogue'
                      ? '✦ Write dialogue'
                    : formKind === 'learn'
                      ? continuing
                        ? 'Next part'
                        : 'Start learning'
                    : continuing
                      ? `Write Chapter ${nextChapterNum}`
                      : pitchBlueprint
                        ? pitchBlueprint.totalChapters === 1
                          ? 'Write story'
                          : 'Write Chapter 1'
                        : chapters === 1
                          ? 'Design story'
                          : 'Design novel'}
              </button>
            </div>
            {preview && (
              <PromptPreview
                data={preview.data}
                onReroll={preview.reroll}
                onClose={() => setPreview(null)}
              />
            )}
          </div>

          {threads.length > 0 && (
            <div className="story-saved">
              <div className="eyebrow">Saved stories</div>
              {/* Every saved story, made tap-anywhere readable without a
                  network. Always on show, so it can be found before the flight
                  rather than discovered mid-air; it just goes quiet once every
                  word of every story already has a meaning stored. */}
              <div className="story-offline-row">
                <button
                  className="btn small"
                  onClick={() => fillGlossary(savedStories ?? [])}
                  disabled={filling !== null || missingAll === 0}
                  title={
                    missingAll > 0
                      ? `Fetch the ${missingAll} word meanings these stories don't have stored yet, so every word can be tapped offline`
                      : 'Every word of every saved story already has its meaning stored — nothing needs the network'
                  }
                >
                  {filling
                    ? `Downloading ${filling[0]}/${filling[1]}…`
                    : missingAll > 0
                      ? `✦ Save for offline (${missingAll})`
                      : '✓ Ready to read offline'}
                </button>
                {fillError && <span className="note error-note">{fillError}</span>}
              </div>
              {threads.map(({ root, parts }) => {
                const novel = root.novel
                const isNovelComplete = !!novel && 1 + parts.length >= novel.totalChapters
                return (
                <div className="story-thread" key={root.id}>
                  <div className={`story-saved-row${root.finishedAt ? ' is-finished' : ''}`}>
                    <button className="story-saved-open" onClick={() => openStory(root)}>
                      <span className="story-saved-title">
                        {root.finishedAt && <span className="story-done" title="Finished">✓</span>}
                        {novel ? novel.bookTitle : root.title}
                      </span>
                      <span className="story-saved-meta">
                        {novel
                          ? novel.totalChapters === 1
                            ? 'Short story · '
                            : `Novel · ${1 + parts.length}/${novel.totalChapters} ch · `
                          : root.kind === 'learn'
                            ? 'Learn · '
                            : root.kind === 'dialogue'
                              ? 'Dialogue · '
                              : root.kind === 'paste'
                                ? 'Pasted · '
                                : ''}
                        {novel && novel.totalChapters > 1 ? `Ch 1: ${root.title} · ` : root.topic ? `${root.topic} · ` : ''}
                        {new Date(root.createdAt).toLocaleDateString()} ·{' '}
                        {countWords(root.story, langCode)} words
                      </span>
                    </button>
                    {((novel && !isNovelComplete) || root.kind === 'learn') && (
                      <button
                        className="btn ghost small"
                        title={novel ? 'Write the next chapter' : 'Write the next part of this series'}
                        onClick={() => continueThread(root, parts)}
                      >
                        {novel ? '✦ Next ch' : '✦ Continue'}
                      </button>
                    )}
                    <button
                      className="btn ghost small"
                      title={
                        parts.length > 0
                          ? 'Delete this story and all its parts'
                          : 'Delete this story'
                      }
                      onClick={() => deleteStory(root.id)}
                    >
                      ✕
                    </button>
                  </div>
                  {/* Newest part first — the one you're most likely to want is
                      right under the thread, not buried below every older part.
                      `parts` stays in reading order for the numbering. */}
                  {parts
                    .map((p, i) => ({ part: p, number: i + 2 }))
                    .reverse()
                    .map(({ part: p, number }) => (
                      <div
                        className={`story-saved-row story-part-row${p.finishedAt ? ' is-finished' : ''}`}
                        key={p.id}
                      >
                        <button className="story-saved-open" onClick={() => openStory(p)}>
                          <span className="story-saved-title">
                            {p.finishedAt && <span className="story-done" title="Finished">✓</span>}
                            <span className="story-part-label">{novel ? `Ch ${number}` : `Part ${number}`}</span> {p.title}
                          </span>
                          <span className="story-saved-meta">
                            {new Date(p.createdAt).toLocaleDateString()} ·{' '}
                            {countWords(p.story, langCode)} words
                          </span>
                        </button>
                        <button
                          className="btn ghost small"
                          title="Delete this part"
                          onClick={() => db.stories.delete(p.id)}
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                </div>
                )
              })}
            </div>
          )}
        </>
      ) : (
        // The palette lives on the page, not the body, so the "N new" stat in
        // the header is painted the same colour as the words it counts.
        <div className="story-page" style={storyColorVars(settings.storyColors)}>
          <div className="story-top-progress" aria-hidden="true">
            <span style={{ width: `${progressPct}%` }} />
          </div>
          {isNovel && rootNovel!.totalChapters > 1 ? (
            <div className="story-part-badge">
              {rootNovel!.bookTitle} · Chapter {chainIdx + 1} of {rootNovel!.totalChapters}
            </div>
          ) : (
            (chainIdx > 0 || plan) && (
              <div className="story-part-badge">
                Part {chainIdx + 1}
                {plan && chainIdx < plan.length ? ` of ${plan.length}` : ''}
              </div>
            )
          )}
          <h2 className="story-title">{story.title}</h2>
          {(prevPart?.ledger?.chronicle.at(-1) ?? prevPart?.bible?.logline) && (
            <p className="story-previously">
              <b>Previously</b>{' '}
              {prevPart!.ledger?.chronicle.at(-1) ?? prevPart!.bible?.logline}
              {story.chosen && (
                <em>
                  {' '}
                  {isNovel ? 'Your note' : 'You chose'}: {story.chosen}.
                </em>
              )}
            </p>
          )}
          <div className="story-book-meta">
            {cast.length > 0 && (
              <details className="story-pill-drawer">
                <summary>Who’s who · {cast.length}</summary>
                <div className="story-cast">
                  <ul>
                    {cast.map((c) => (
                      <li key={c.name}>
                        <b>{c.name}</b>
                        <span> — {c.role}</span>
                        {c.bio && <em>. {c.bio}</em>}
                      </li>
                    ))}
                  </ul>
                </div>
              </details>
            )}
            <details className="story-pill-drawer">
              <summary>
                {cov.total > 0 ? `${covShares.known}% known · ` : ''}
                {stats.words.toLocaleString()} words · ~{stats.readMin} min
              </summary>
              {cov.total > 0 && (
                <div className="story-coverage">
                  <div
                    className="coverage-bar"
                    role="img"
                    aria-label={`${covShares.known}% known, ${covShares.learning}% learning, ${covShares.new}% new`}
                  >
                    <span className="cov-known" style={{ width: `${(cov.known / cov.total) * 100}%` }} />
                    <span className="cov-learning" style={{ width: `${(cov.learning / cov.total) * 100}%` }} />
                    <span className="cov-new" style={{ width: `${(cov.new / cov.total) * 100}%` }} />
                  </div>
                  <div className="coverage-legend">
                    <span
                      className="cov-known"
                      title={`${cov.known} of the ${cov.total} words you'll read are ones you know — ${cov.distinct.known} different words`}
                    >
                      <b>{covShares.known}%</b> known
                    </span>
                    {cov.learning > 0 && (
                      <span
                        className="cov-learning"
                        title={`${cov.learning} of the ${cov.total} words you'll read are still in study — ${cov.distinct.learning} different words`}
                      >
                        <b>{covShares.learning}%</b> learning · {cov.distinct.learning}
                      </span>
                    )}
                    {cov.new > 0 && (
                      <span
                        className="cov-new"
                        title={`${cov.new} of the ${cov.total} words you'll read aren't in your deck — ${cov.distinct.new} different words, highlighted below`}
                      >
                        <b>{covShares.new}%</b> new · {cov.distinct.new}
                      </span>
                    )}
                    {covLevel && (
                      <span className="coverage-level" title={covLevel.hint}>
                        {covLevel.label}
                        {cov.new > 0 && ` · a new word every ${Math.round(cov.total / cov.new)}`}
                      </span>
                    )}
                  </div>
                </div>
              )}
              <div className="story-stats">
                <span title="Words in the story">{stats.words} words</span>
                <span title="Distinct words">{stats.unique} unique</span>
                {stats.perSentence > 0 && (
                  <span title="Average sentence length — longer sentences are harder to hold in your head">
                    ~{stats.perSentence} per sentence
                  </span>
                )}
                {troubleMet.length > 0 && (
                  <span title={`Words you keep forgetting, woven into this story: ${troubleMet.join(', ')}`}>
                    {troubleMet.length} trouble {troubleMet.length === 1 ? 'word' : 'words'}
                  </span>
                )}
                {stats.bankTotal > 0 && (
                  <span
                    className="story-stat-bank"
                    title={`${stats.bankUsed} of the ${stats.bankTotal} words in your bank appear in this story`}
                  >
                    {stats.bankPct}% of your bank
                  </span>
                )}
                <span title="Estimated time to read">~{stats.readMin} min read</span>
              </div>
            </details>
            {story.summary &&
              (isNovel ? (
                <details className="story-pill-drawer">
                  <summary>Chapter summary (spoilers)</summary>
                  <p className="story-pill-text">{story.summary}</p>
                </details>
              ) : (
                <p className="story-summary">
                  <b>
                    {story.kind === 'learn' || story.kind === 'paste'
                      ? 'In short'
                      : story.kind === 'dialogue'
                        ? 'Scene'
                        : 'The story'}
                  </b>{' '}
                  {story.summary}
                </p>
              ))}
            {plan && plan.length > 0 && (
              <details className="story-plan">
                <summary>The series</summary>
                <ol>
                  {plan.map((line, i) => (
                    <li key={i} className={i === chainIdx ? 'is-current' : i < chainIdx ? 'is-done' : ''}>
                      {planTitle(line)}
                    </li>
                  ))}
                </ol>
              </details>
            )}
            {isNovel && (story.scenePlan || story.ledger || rootNovel!.chapters.length > 1) && (
              <details className="story-plan story-writers-notes">
                <summary>Writer’s notes (spoilers)</summary>
                <div className="writers-notes-body">
                  {story.scenePlan && (
                    <div className="writers-notes-section">
                      <div className="eyebrow">
                        Chapter {story.scenePlan.chapterNumber} · {story.scenePlan.role}
                      </div>
                      {story.scenePlan.outlineRevisionNote && (
                        <p className="note">Outline adjusted: {story.scenePlan.outlineRevisionNote}</p>
                      )}
                      <ol>
                        {story.scenePlan.scenes.map((sc, i) => (
                          <li key={i}>
                            <b>{sc.setting}</b> ({sc.present.join(', ')}): {sc.action}{' '}
                            <em>Shift: {sc.shift}</em>
                          </li>
                        ))}
                      </ol>
                      <p className="note">Closing beat: {story.scenePlan.endingImageOrBeat}</p>
                    </div>
                  )}
                  {story.ledger && story.ledger.characters.length > 0 && (
                    <div className="writers-notes-section">
                      <div className="eyebrow">Character epistemic state</div>
                      <ul>
                        {story.ledger.characters.map((c) => (
                          <li key={c.name}>
                            <b>{c.name}</b> — {c.situation} ({c.emotionalState})
                            {c.knows.length > 0 && <div>Knows: {c.knows.join(' · ')}</div>}
                            {c.believesOrAssumes.length > 0 && (
                              <div>Assumes: {c.believesOrAssumes.join(' · ')}</div>
                            )}
                            {c.hiding.length > 0 && <div>Hiding: {c.hiding.join(' · ')}</div>}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {story.ledger && story.ledger.setupStatus.length > 0 && (
                    <div className="writers-notes-section">
                      <div className="eyebrow">Setups</div>
                      <ul>
                        {story.ledger.setupStatus.map((s) => (
                          <li key={s.id}>
                            <b>{s.id}</b>: {s.status}
                            {s.note ? ` — ${s.note}` : ''}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {rootNovel!.chapters.length > 1 && (
                    <div className="writers-notes-section">
                      <div className="eyebrow">Book roadmap</div>
                      <ol>
                        {rootNovel!.chapters.map((ch, i) => (
                          <li
                            key={ch.number}
                            className={i === chainIdx ? 'is-current' : i < chainIdx ? 'is-done' : ''}
                          >
                            [{ch.role}] {ch.intention} <em>(End: {ch.endingFeel})</em>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}
                </div>
              </details>
            )}
          </div>
          {annotatingId === story.id && (
            <p className="story-annotating">Still looking up the words and the {native}…</p>
          )}

          <div className={`story-read-bar${moreOpen ? ' more-open' : ''}`}>
            {/* One slim, always-visible row: play, how far through you are,
                the marker, and a "more" toggle. Everything used less often
                folds away behind that toggle. */}
            <div className="story-bar-head">
              {canRead && (
                <button
                  className={`btn small icon-btn${reading ? ' accent' : ' primary'}`}
                  onClick={toggleReading}
                  title={reading ? 'Pause reading' : 'Read the story aloud'}
                  aria-label={reading ? 'Pause reading' : 'Read the story aloud'}
                >
                  <Icon name={reading ? 'pause' : 'play'} />
                </button>
              )}
              <div
                className="story-progress"
                title={`${progressPct}% of the way through this story`}
              >
                <span className="story-progress-track">
                  <span className="story-progress-fill" style={{ width: `${progressPct}%` }} />
                  {bookmarkPct != null && (
                    <span
                      className="story-progress-mark"
                      style={{ left: `${bookmarkPct}%` }}
                      title={`Your marker is at ${bookmarkPct}%`}
                    />
                  )}
                </span>
                <span className="story-progress-pct">{progressPct}%</span>
              </div>
              <button
                className={`btn small story-mark-btn ${marking ? 'accent' : 'ghost'}${
                  !marking && story.bookmark != null ? ' bookmarked' : ''
                }`}
                onClick={() => setMarking((m) => !m)}
                title={
                  marking
                    ? 'Cancel — or tap a word in the story'
                    : story.bookmark != null
                      ? 'Move your reading marker'
                      : 'Mark your place — then tap a word'
                }
                aria-label={
                  marking
                    ? 'Cancel marking'
                    : story.bookmark != null
                      ? 'Move marker'
                      : 'Mark spot'
                }
              >
                {marking ? (
                  <>
                    <Icon name="x" /> Tap a word
                  </>
                ) : (
                  <>
                    <Icon name="bookmark" />
                    <span className="bar-label">
                      {story.bookmark != null ? 'Move marker' : 'Mark spot'}
                    </span>
                  </>
                )}
              </button>
              {!marking && story.bookmark != null && (
                <button
                  className="btn small ghost story-mark-btn"
                  onClick={jumpToBookmark}
                  title="Go to your marker"
                  aria-label="Go to marker"
                >
                  <Icon name="bookmarkGo" />
                  <span className="bar-label">Go to marker</span>
                </button>
              )}
              <button
                className={`btn small icon-btn ${moreOpen ? '' : 'ghost'}`}
                onClick={() => saveSettings({ storyMoreOpen: !moreOpen })}
                aria-expanded={moreOpen}
                title={moreOpen ? 'Hide the other reading controls' : 'Audio, text size, speed and more'}
                aria-label={moreOpen ? 'Hide the other reading controls' : 'More reading controls'}
              >
                <Icon name="sliders" />
              </button>
            </div>
            {/* Always in view while reading, folded or not. */}
            <div className="story-bar-today">{todayLine}</div>
            {((canPrepareNext && (progress >= 0.65 || !!prepForThis)) ||
              (isNovel && !!nextPart && progress >= 0.65 && progress < 0.96)) && (
              <div className="story-prep-strip">
                {nextPart ? (
                  <button className="story-prep-ready" onClick={() => openStory(nextPart)}>
                    ✓ Chapter {chainIdx + 2} ready — open →
                  </button>
                ) : isPreparingThis ? (
                  <span className="story-prep-status">
                    Preparing Chapter {chainIdx + 2} · {prepForThis!.label}…
                  </span>
                ) : prepForThis?.error ? (
                  <>
                    <span className="note error-note">{prepForThis.error}</span>
                    <button
                      className="btn small ghost"
                      onClick={() => void prepareNextChapter(chain[0], story, chainIdx + 2)}
                    >
                      Retry
                    </button>
                  </>
                ) : (
                  <button
                    className="btn small ghost"
                    onClick={() => void prepareNextChapter(chain[0], story, chainIdx + 2)}
                  >
                    ✦ Prepare Ch {chainIdx + 2} in background
                  </button>
                )}
              </div>
            )}

            {moreOpen && (
            <div className="story-bar-controls">
            {canRead && (
              <div className="story-play-group">
                <button
                  className="btn small ghost icon-btn"
                  onClick={() => skip(-1)}
                  title="Previous sentence"
                  aria-label="Previous sentence"
                  disabled={(activeSentence ?? 0) <= 0}
                >
                  <Icon name="skipBack" />
                </button>
                <button
                  className="btn small ghost icon-btn"
                  onClick={() => skip(1)}
                  title="Next sentence"
                  aria-label="Next sentence"
                  disabled={(activeSentence ?? 0) >= sentences.length - 1}
                >
                  <Icon name="skipForward" />
                </button>
                <button
                  className="btn small ghost"
                  onClick={() => readAloud(0)}
                  title="Play the whole story from the start — with lock-screen and headphone controls, so it keeps going with the screen off"
                >
                  <Icon name="headphones" /> Podcast
                </button>
              </div>
            )}

            {hasRoman && (
              <button
                className={`btn small ${romanMode === 'off' ? 'ghost' : ''}`}
                onClick={cycleRomanMode}
                title="Romanization above the words — off, new words only, or all words"
              >
                <span className="roman-glyph">Aa</span> {romanMode}
              </button>
            )}

            {langCode === 'zh' && (
              <button
                className={`btn small ${showToneMarks ? '' : 'ghost'}`}
                onClick={() => saveSettings({ storyToneMarks: !showToneMarks })}
                aria-pressed={showToneMarks}
                title="Faint tone marks above Chinese characters (hides automatically when full pinyin is shown)"
              >
                <span className="roman-glyph">āˊ</span> {showToneMarks ? 'on' : 'off'}
              </button>
            )}

            {hasEmoji && (
              <button
                className={`btn small ${showEmoji ? '' : 'ghost'}`}
                onClick={() => saveSettings({ storyEmoji: !showEmoji })}
                aria-pressed={showEmoji}
                title="Mnemonic emoji in front of the words you're still learning"
              >
                <span className="emoji-glyph" aria-hidden="true">
                  🙂
                </span>{' '}
                {showEmoji ? 'on' : 'off'}
              </button>
            )}

            <button
              className={`btn small ${glossMode === 'off' ? 'ghost' : ''}`}
              onClick={cycleGlossMode}
              title={
                glossMode === 'off'
                  ? 'Meanings above words: off'
                  : glossMode === 'first'
                    ? 'Meanings above words: the first time each new word appears'
                    : 'Meanings above words: every new and in-study word, every time'
              }
            >
              <span className="roman-glyph">abc</span>{' '}
              {glossMode === 'off' ? 'off' : glossMode === 'first' ? 'new' : 'all'}
            </button>

            {isPhone && (
              <button
                className={`btn small ${thumbSetting === 'off' ? 'ghost' : ''}`}
                onClick={cycleThumb}
                title={
                  thumbSetting === 'off'
                    ? 'Word pop-up: normal'
                    : `Word pop-up: one-handed, buttons on the ${thumbSetting}`
                }
              >
                <span aria-hidden="true">✋</span> {thumbSetting}
              </button>
            )}

            <div className="story-size">
              <button
                className="btn small ghost"
                onClick={() => changeFontScale(-0.1)}
                disabled={settings.storyFontScale <= FONT_SCALE_MIN}
                title="Smaller text"
                aria-label="Smaller text"
              >
                A−
              </button>
              <button
                className="btn small ghost"
                onClick={() => changeFontScale(0.1)}
                disabled={settings.storyFontScale >= FONT_SCALE_MAX}
                title="Larger text"
                aria-label="Larger text"
              >
                A+
              </button>
            </div>

            {canRead && (
              <div className="story-rate" title="Read-aloud speed">
                <button
                  className="btn small ghost"
                  onClick={() => changeRate(-RATE_STEP)}
                  disabled={rate <= RATE_MIN}
                  aria-label="Slower"
                >
                  −
                </button>
                <span className="story-gap">speed {Math.round(rate * 100)}%</span>
                <button
                  className="btn small ghost"
                  onClick={() => changeRate(RATE_STEP)}
                  disabled={rate >= RATE_MAX}
                  aria-label="Faster"
                >
                  +
                </button>
              </div>
            )}
            {canRead && (
              <div
                className="story-rate"
                title="Silence between words read aloud — 0 reads each sentence whole"
              >
                <button
                  className="btn small ghost"
                  onClick={() => changeWordGap(-WORD_GAP_STEP)}
                  disabled={wordGap <= 0}
                  aria-label="Shorter gap between words"
                >
                  −
                </button>
                <span className="story-gap">gap {wordGap} ms</span>
                <button
                  className="btn small ghost"
                  onClick={() => changeWordGap(WORD_GAP_STEP)}
                  disabled={wordGap >= WORD_GAP_MAX}
                  aria-label="Longer gap between words"
                >
                  +
                </button>
              </div>
            )}
            {story.bookmark != null && (
              <button
                className="btn small ghost"
                onClick={() => setBookmark(undefined)}
                title="Remove the reading marker"
              >
                <Icon name="x" /> Remove marker
              </button>
            )}
            {canPrepareNext && !isPreparingThis && (
              <button
                className="btn small ghost"
                onClick={() => void prepareNextChapter(chain[0], story, chainIdx + 2)}
                title="Generate the next chapter silently while you finish reading"
              >
                ✦ Prepare Ch {chainIdx + 2}
              </button>
            )}
            </div>
            )}
          </div>

          {marking && (
            <p className="note story-mark-hint">Tap the word in the story where you stopped reading.</p>
          )}
          <div
            ref={storyBodyRef}
            className={`story-body${marking ? ' marking' : ''}${isScriptView ? ' is-dialogue' : ''}${showToneMarks ? ' has-tone-marks' : ''}${triage ? ' is-triaging' : ''}`}
            style={{ fontSize: `${17 * settings.storyFontScale}px` }}
            onPointerDown={onBodyPointerDown}
            onContextMenu={onBodyContextMenu}
            onKeyDown={onBodyKeyDown}
          >
            {paraGroups.map(({ paraIdx, sentenceIndices, isScene, speakerPrefixLen, speakerColor }) => (
              <div key={paraIdx} className={`story-para${isScene ? ' is-scene-header' : ''}`}>
                <span className="story-para-text">
                  {sentenceIndices.map((i, siInPara) => {
                    const tokens = layout.rows[i] ?? []
                    const rowBaseTones = sentenceTones?.[i]
                    let charOffset = 0
                    const prefixEnd = siInPara === 0 ? speakerPrefixLen : 0
                    return (
                      <span
                        key={i}
                        ref={(el) => {
                          sentenceRefs.current[i] = el
                        }}
                        className={`story-sentence${reading && i === activeSentence ? ' active' : ''}`}
                      >
                        {tokens.map((t, ti) => {
                          const tokChars = Array.from(t.tok)
                          const start = charOffset
                          const end = start + tokChars.length
                          charOffset = end
                          const isSpeaker = prefixEnd > 0 && start < prefixEnd
                          if (t.wordIdx < 0)
                            return (
                              <span
                                key={ti}
                                className={
                                  [
                                    t.quoted ? 'story-quoted' : '',
                                    isSpeaker ? 'story-speaker' : '',
                                  ]
                                    .filter(Boolean)
                                    .join(' ') || undefined
                                }
                                data-speaker-color={isSpeaker && speakerColor != null ? speakerColor : undefined}
                              >
                                {t.tok}
                              </span>
                            )
                          const marked = t.wordIdx === story.bookmark
                          const key = defKey(t.tok)
                          const isName = nameKeys.has(key)
                          const isNew = !isName && isNewWord(key)
                          const inStudy = !isName && !isNew && isInStudy(key)
                          const fade = isNew ? fadeFor(key) : 0
                          const cls = isName
                            ? ' story-name'
                            : isNew
                              ? isRareWord(t.tok, key)
                                ? ' new-word rare-word'
                                : ' new-word'
                              : inStudy
                                ? ' study-word'
                                : ' plain'
                          const emoji = showEmoji && (isNew || inStudy) ? emojiFor(key) : undefined
                          const roman =
                            romanMode === 'all' || (romanMode === 'new' && isNew)
                              ? romanFor(t.tok, defs.get(key)?.roman)
                              : undefined
                          let tokenTones: (ZhTone | null)[] | undefined
                          if (showToneMarks && !roman && rowBaseTones) {
                            const slice = rowBaseTones.slice(start, end)
                            const gRoman = glossaryRomanByKey.get(key)
                            if (gRoman) {
                              let nextHanTone: ZhTone | null = null
                              for (let idx = end; idx < rowBaseTones.length; idx++) {
                                if (rowBaseTones[idx] != null) {
                                  nextHanTone = rowBaseTones[idx]
                                  break
                                }
                              }
                              tokenTones = applyGlossaryTones(tokChars, slice, gRoman, nextHanTone)
                            } else {
                              tokenTones = slice
                            }
                          }
                          const body = tokenTones ? renderTonedWord(t.tok, tokenTones) : t.tok
                          const gloss =
                            glossMode === 'all' && (isNew || inStudy)
                              ? microGloss(
                                  defs.get(key)?.meaning ??
                                    cardByKey.get(resolveDeckKey(key) ?? '')?.meaning,
                                )
                              : glossMode === 'first' && isNew && fade === 0 && firstAt.get(key) === t.wordIdx
                                ? microGloss(defs.get(key)?.meaning)
                                : undefined
                          const ruby = [roman, gloss].filter(Boolean).join(' · ')
                          return (
                            <span key={ti} className={marked ? 'story-marked-word' : undefined}>
                              {marked && <Icon name="bookmark" className="story-bookmark-marker" />}
                              <button
                                ref={
                                  marked
                                    ? (el) => {
                                        bookmarkWordRef.current = el
                                      }
                                    : undefined
                                }
                                className={`story-word${cls}${t.quoted ? ' story-quoted' : ''}${isSpeaker ? ' story-speaker' : ''}${triage?.wordIdx === t.wordIdx ? ' is-triaging' : ''}`}
                                data-speaker-color={isSpeaker && speakerColor != null ? speakerColor : undefined}
                                data-word-idx={t.wordIdx}
                                data-tok={t.tok}
                                onClick={() => onWordTap(t.tok, t.wordIdx)}
                              >
                                {emoji && (
                                  <span className="story-word-emoji" aria-hidden="true">
                                    {emoji}
                                  </span>
                                )}
                                {ruby ? (
                                  <ruby>
                                    {body}
                                    <rt className={gloss ? 'rt-gloss' : undefined}>{ruby}</rt>
                                  </ruby>
                                ) : (
                                  body
                                )}
                              </button>
                            </span>
                          )
                        })}
                      </span>
                    )
                  })}
                </span>
                {hasAlignedParas && (
                  <button
                    type="button"
                    className={`para-en-btn${openParas.has(paraIdx) ? ' on' : ''}`}
                    title={
                      openParas.has(paraIdx)
                        ? `Hide ${native} translation for this paragraph`
                        : `Peek at ${native} translation for this paragraph`
                    }
                    onClick={() => toggleParaEn(paraIdx)}
                  >
                    {(langCodeFor(native) ?? native.slice(0, 2)).toUpperCase()}
                  </button>
                )}
                {hasAlignedParas && openParas.has(paraIdx) && transParas[paraIdx] && (
                  <div className="story-para-en">{transParas[paraIdx]}</div>
                )}
              </div>
            ))}
          </div>
          {showTranslation && <div className="story-translation">{story.translation}</div>}

          {(markedKnown.length > 0 || markedStudy.length > 0) && (
            <div className="story-marked">
              {markedKnown.length > 0 && (
                <div className="story-marked-group">
                  <div className="eyebrow">Marked known this time · {markedKnown.length}</div>
                  <ul>
                    {markedKnown.map((c) => (
                      <li key={c.id}>
                        <b>{c.word}</b> <span>{c.meaning}</span>
                        <FavoriteButton
                          active={!!c.favorite}
                          word={c.word}
                          variant="chip"
                          onToggle={() => void setCardFavorite([c.id], !c.favorite)}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {markedStudy.length > 0 && (
                <div className="story-marked-group">
                  <div className="eyebrow">Now studying · {markedStudy.length}</div>
                  <ul>
                    {markedStudy.map((c) => (
                      <li key={c.id}>
                        <b>{c.word}</b> <span>{c.meaning}</span>
                        <FavoriteButton
                          active={!!c.favorite}
                          word={c.word}
                          variant="chip"
                          onToggle={() => void setCardFavorite([c.id], !c.favorite)}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {!nextPart && isNovel && chainIdx + 1 < rootNovel!.totalChapters && (
            <div className="story-next-chapter">
              <div className="eyebrow">
                Up next · Chapter {chainIdx + 2} of {rootNovel!.totalChapters}
              </div>
              <textarea
                className="story-nudge-input"
                value={nudge}
                onChange={(e) => setNudge(e.target.value)}
                onFocus={() => setInInput(true)}
                onBlur={() => setInInput(false)}
                placeholder="Note to the author (optional) — e.g. slow down for a quiet scene"
                disabled={loading}
              />
              {traceList}
              {error && <p className="note error-note">{error}</p>}
              <div className="story-next-chapter-actions">
                <button
                  className="btn ghost small"
                  disabled={loading}
                  onClick={() => {
                    if (chainGroup) continueThread(chainGroup.root, chainGroup.parts)
                  }}
                >
                  Options…
                </button>
                <button
                  className="btn accent"
                  disabled={loading || isPreparingThis}
                  onClick={() =>
                    void runNovelChapter({
                      blueprint: rootNovel!,
                      rootId: chain[0].id,
                      chapterNumber: chainIdx + 2,
                      previous: story,
                      register: chain[0].register ?? 'standard',
                      nudgeText: nudge,
                    })
                  }
                >
                  {isPreparingThis
                    ? `Preparing Chapter ${chainIdx + 2} (${prepForThis!.label})…`
                    : loading
                      ? `${steps.find((s) => s.ms == null)?.label ?? 'Planning'}…`
                      : `Write Chapter ${chainIdx + 2} →`}
                </button>
              </div>
            </div>
          )}

          {!nextPart && isNovel && chainIdx + 1 >= rootNovel!.totalChapters && (
            <div className="story-the-end">
              The End — “{rootNovel!.bookTitle}” ({rootNovel!.totalChapters}{' '}
              {rootNovel!.totalChapters === 1 ? 'chapter' : 'chapters'})
            </div>
          )}

          {nextPart && (
            <div className="story-next">
              <div className="eyebrow">{isNovel ? 'Next chapter' : 'Next part'}</div>
              <button className="story-next-link" onClick={() => openStory(nextPart)}>
                <span className="story-next-title">{nextPart.title}</span>
                <span className="story-next-meta">
                  {isNovel ? `Chapter ${chainIdx + 2}` : `Part ${chainIdx + 2}`}
                  {nextPart.chosen
                    ? ` · ${isNovel ? 'your note' : 'you asked for'}: ${nextPart.chosen}`
                    : ''}
                </span>
              </button>
            </div>
          )}

          <div className="story-toolbar">
            <button
              className="btn ghost small"
              onClick={() => fillGlossary([story])}
              disabled={filling !== null || missing.length === 0}
              title={
                missing.length > 0
                  ? `${missing.length} of this story's words have no meaning stored — tapping them needs a connection. Fetch them now.`
                  : 'Every word of this story can be tapped offline'
              }
            >
              {filling
                ? `Downloading ${filling[0]}/${filling[1]}…`
                : missing.length > 0
                  ? `✦ Save for offline (${missing.length})`
                  : '✓ Ready offline'}
            </button>
            <button
              className="btn ghost small"
              onClick={() => void refreshGlossary(story)}
              disabled={annotatingId === story.id || filling !== null}
              title="Rebuild this story’s word glossary from scratch"
            >
              {annotatingId === story.id ? 'Refreshing…' : '↻ Refresh glossary'}
            </button>
            {/* A story can arrive without its English: the translation pass is
                allowed to fail rather than take the story down with it. Offer
                the toggle only when there is something behind it. */}
            {story.translation && (
              <button className="btn ghost small" onClick={() => setShowTranslation((s) => !s)}>
                {showTranslation ? 'Hide translation' : 'Show translation'}
              </button>
            )}
            {story.kind === 'learn' && (
              <button
                className="btn ghost small"
                title="Write the next part of this series"
                onClick={() => {
                  const g = threads.find((t) => t.root.id === (story.parentId ?? story.id))
                  if (g) continueThread(g.root, g.parts)
                }}
              >
                ✦ Continue
              </button>
            )}
            {remainingNew.length > 0 && (
              <button
                className="btn ghost small"
                title="Mark every remaining highlighted word in this text as known so they stop showing as new"
                onClick={() => void markRemainingKnown()}
              >
                ✓ Mark rest known ({remainingNew.length})
              </button>
            )}
            <button
              className={`btn ghost small${story.finishedAt ? ' accent' : ''}`}
              title={
                story.finishedAt
                  ? `Finished ${new Date(story.finishedAt).toLocaleDateString()} — tap to reopen it`
                  : 'Done with this one — it stops being offered as “continue reading”'
              }
              onClick={() => toggleFinished(story)}
            >
              {story.finishedAt ? '✓ Finished' : 'Mark as finished'}
            </button>
            <button
              className="btn ghost small"
              onClick={() => {
                setStory(null)
                setContinuing(null)
              }}
            >
              ← All stories
            </button>
          </div>
          {fillError && <p className="note error-note">{fillError}</p>}

          {newWords.length > 0 && (
            <div className="story-new-words">
              <div className="eyebrow">New words in this story</div>
              <div className="chip-list">
                {newWords.map((w) => {
                  const chipKey = defKey(w.word)
                  const chipCard = cardByKey.get(chipKey)
                  const chipRoman = romanFor(w.word, w.roman)
                  const storyExample = () => {
                    const idx = firstAt.get(chipKey)
                    const si = idx != null ? layout.wordToSentence[idx] : undefined
                    const ex = si != null ? sentences[si]?.trim() : undefined
                    const exTr = ex ? story.sentenceNotes?.[ex]?.translation : undefined
                    return { ex, exTr }
                  }
                  return (
                    <span key={w.word} className="chip">
                      {w.emoji && <span className="chip-emoji">{w.emoji}</span>}
                      {w.word}
                      {chipRoman && <span className="chip-roman">{chipRoman}</span>}
                      <em>{w.meaning}</em>
                      <FavoriteButton
                        active={!!chipCard?.favorite}
                        word={w.word}
                        variant="chip"
                        title={
                          chipCard?.favorite
                            ? `Remove “${w.word}” from favorites`
                            : chipCard
                              ? `Save “${w.word}” to favorites`
                              : `Save “${w.word}” to deck & favorites`
                        }
                        onToggle={() => {
                          const { ex, exTr } = storyExample()
                          void toggleStoryFavorite({
                            card: chipCard,
                            word: w.word,
                            meaning: w.meaning,
                            roman: chipRoman,
                            emoji: w.emoji,
                            example: ex,
                            exampleTranslation: exTr,
                          })
                        }}
                      />
                      {deckKeys.has(chipKey) ? (
                        <b className="chip-added">✓</b>
                      ) : (
                        <button
                          className="add-word"
                          title={`Add “${w.word}” to the deck`}
                          onClick={() => {
                            const { ex, exTr } = storyExample()
                            void addWord(w.word, w.meaning, 'inStudy', chipRoman, w.emoji, ex, exTr)
                          }}
                        >
                          +
                        </button>
                      )}
                      {!deckKeys.has(chipKey) && (
                        <button
                          className="add-word ignore"
                          title={`Ignore “${w.word}” — not vocabulary, just stop flagging it as new`}
                          onClick={() => addWord(w.word, w.meaning, 'ignored', chipRoman, w.emoji)}
                        >
                          ⊘
                        </button>
                      )}
                    </span>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {story && triage && (() => {
        const deckKey = resolveDeckKey(triage.key)
        const card = deckKey ? cardByKey.get(deckKey) : undefined
        const def = defs.get(triage.key)
        const curStatus = card ? statusOf(card) : null
        const disabled = new Set<TriageAction>()
        if (curStatus === 'known') disabled.add('known')
        if (curStatus === 'inStudy') disabled.add('inStudy')
        if (curStatus === 'ignored') disabled.add('ignored')
        const word = def?.word || triage.display
        const meaning = def?.meaning || card?.meaning || ''
        const roman = romanFor(word, def?.roman || card?.roman)
        const rootLabel =
          card && defKey(card.word) !== triage.key
            ? `→ ${card.word}`
            : def?.root && defKey(def.root) !== triage.key
              ? `→ ${def.root}`
              : undefined
        return (
          <WordTriageBubbles
            layout={triage.layout}
            word={word}
            roman={roman}
            meaning={meaning}
            rootLabel={rootLabel}
            loading={!meaning && !def && !card}
            currentStatus={curStatus}
            isFavorite={!!card?.favorite}
            activeAction={triage.activeAction}
            disabledActions={disabled}
            colorVars={storyColorVars(settings.storyColors)}
          />
        )
      })()}
      {story && (
        <WordTriageToast
          toast={triageToast}
          onUndo={() => void undoTriage()}
          onDismiss={() => {
            if (triageToastTimerRef.current) clearTimeout(triageToastTimerRef.current)
            setTriageToast(null)
            triageUndoRef.current = null
          }}
        />
      )}

      {selected && familyRoot && (() => {
        const saved = listedFamily(familyRoot) ?? familyByRoot.get(familyRoot)
        const statusOfKey = (k: string): FamilyStatus => {
          const c = cardByKey.get(k)
          return !c ? 'none' : c.ignored ? 'ignored' : c.known ? 'known' : 'study'
        }
        // Until the family is looked up — or when it can't be, offline — the
        // members the deck already holds are what there is to show.
        // Alongside a looked-up family, deck words it leaves out (a casual
        // form, a rarer derivation) still show, under "Other forms".
        const inDeck = familyIndex
          .filter((f) => f.stems.has(familyRoot) && f.key !== familyRoot)
          .map((f) => ({ word: f.card.word, meaning: f.card.meaning, group: 'other' as const, affix: '' }))
        const forms = saved
          ? [
              ...saved.forms,
              ...inDeck.filter((d) => !saved.forms.some((f) => defKey(f.word) === defKey(d.word))),
            ]
          : inDeck
        const sections = familySections(forms, statusOfKey, (k) => encounters.get(k)?.seen ?? 0)
        const rootMeaning =
          saved?.rootMeaning || (selected.root ? selected.rootMeaning : selected.meaning) || ''
        const back = () => setFamilyRoot(null)
        return (
          <div
            className={`word-sheet-backdrop${thumb ? ' thumb' : ''}`}
            onClick={() => setSelected(null)}
          >
            <div
              className={`word-sheet family-sheet${thumb ? ' thumb' : ''}`}
              style={storyColorVars(settings.storyColors)}
              onClick={(e) => e.stopPropagation()}
            >
              {!thumb && (
                <button className="family-back" onClick={back}>
                  ← {selected.word}
                </button>
              )}
              <div className="word-sheet-word">
                {familyRoot}
                {canRead && (
                  <button
                    className="speak-btn"
                    aria-label={`Pronounce ${familyRoot}`}
                    onClick={() => pronounce(familyRoot)}
                  >
                    <Icon name="volume" />
                  </button>
                )}
              </div>
              {rootMeaning && <div className="word-sheet-meaning">{rootMeaning}</div>}
              <div className="family-list">
                {familyBusy === familyRoot && !saved && (
                  <p className="note">Looking up the family…</p>
                )}
                {familyError && !saved && familyBusy !== familyRoot && (
                  <p className="note error">
                    {familyError}{' '}
                    <button className="btn small" onClick={() => openFamily(familyRoot, rootMeaning)}>
                      Try again
                    </button>
                  </p>
                )}
                {!saved && sections.length > 0 && (
                  <div className="family-group-label">Already in your deck</div>
                )}
                {saved && sections.length === 0 && (
                  <p className="note">No other common forms of this word.</p>
                )}
                {sections.map((sec) => (
                  <div key={sec.group} className="family-group">
                    {saved && <div className="family-group-label">{sec.label}</div>}
                    {sec.rows.map((r) => {
                      const famCard = cardByKey.get(r.key)
                      return (
                      <div key={r.key} className="family-row">
                        <button
                          className="family-row-main"
                          onClick={() => setFamilyRow((cur) => (cur === r.key ? null : r.key))}
                        >
                          <i className={`family-dot ${r.status}`} aria-hidden="true" />
                          <span className="family-word">{r.word}</span>
                          <span className="family-meaning">{r.meaning}</span>
                          {(r.affix || r.met > 0) && (
                            <span className="family-note">
                              {[r.affix, r.met > 0 ? `met ${r.met}×` : ''].filter(Boolean).join(' · ')}
                            </span>
                          )}
                        </button>
                        <div className="family-row-actions">
                          <FavoriteButton
                            active={!!famCard?.favorite}
                            word={r.word}
                            variant="chip"
                            onToggle={() =>
                              void toggleStoryFavorite({
                                card: famCard,
                                word: r.word,
                                meaning: r.meaning,
                                example: r.example,
                                exampleTranslation: r.exampleTranslation,
                              })
                            }
                          />
                          {r.status === 'none' && (
                            <button
                              className="family-add"
                              aria-label={`Add ${r.word} to your deck`}
                              title="Add to your deck, in study"
                              onClick={() => addWord(r.word, r.meaning, 'inStudy')}
                            >
                              +
                            </button>
                          )}
                        </div>
                        {familyRow === r.key && r.example && (
                          <div className="family-example">
                            {r.example}
                            {r.exampleTranslation && <span>{r.exampleTranslation}</span>}
                          </div>
                        )}
                      </div>
                      )
                    })}
                  </div>
                ))}
              </div>
              {/* One-handed, the panel is too tall for buttons riding above
                  it to stay in reach, so they sit along its foot instead. */}
              {thumb ? (
                <div className={`thumb-rail family-foot ${thumb}`}>
                  <button className="thumb-btn icon" aria-label="Back to the word" onClick={back}>
                    ←
                  </button>
                  <button className="thumb-btn icon" aria-label="Close" onClick={() => setSelected(null)}>
                    ×
                  </button>
                </div>
              ) : (
                <div className="word-sheet-actions">
                  <button className="btn small ghost" onClick={() => setSelected(null)}>
                    Close
                  </button>
                </div>
              )}
            </div>
          </div>
        )
      })()}
      {selected && !familyRoot && (
        <div
          className={`word-sheet-backdrop${thumb ? ' thumb' : ''}`}
          onClick={() => setSelected(null)}
        >
          <div
            className={`word-sheet${thumb ? ' thumb' : ''}`}
            onClick={(e) => e.stopPropagation()}
            onTouchStart={(e) => {
              if (selectedHanChars.length === 0 || e.touches.length !== 1) return
              const t = e.touches[0]
              sheetTouchRef.current = { x: t.clientX, y: t.clientY }
            }}
            onTouchEnd={(e) => {
              const start = sheetTouchRef.current
              sheetTouchRef.current = null
              if (!start || selectedHanChars.length === 0 || e.changedTouches.length !== 1) return
              const t = e.changedTouches[0]
              const dx = t.clientX - start.x
              const dy = t.clientY - start.y
              if (Math.abs(dx) >= 44 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                setSheetPage((p) =>
                  dx < 0 ? Math.min(selectedHanChars.length, p + 1) : Math.max(0, p - 1),
                )
              }
            }}
          >
            {/* One-handed: the buttons float up the chosen edge, just above
                the panel, where the thumb already is. A tap anywhere else
                closes it, as in the normal pop-up. */}
            {thumb && (
              <div className={`thumb-rail ${thumb}`}>
                {activeChar ? (
                  <button className="thumb-btn" onClick={() => setSheetPage(0)}>
                    ← Word
                  </button>
                ) : (
                  WORD_STATUSES.map((s) => (
                    <button
                      key={s.key}
                      className={`thumb-btn${selectedCard && statusOf(selectedCard) === s.key ? ' on' : ''}`}
                      title={s.title}
                      disabled={!selectedCard && !selected.meaning}
                      onClick={() => {
                        if (selectedCard) void setCardStatus([selectedCard.id], s.key)
                        else
                          void addWord(
                            selected.word,
                            selected.meaning,
                            s.key,
                            selectedRoman,
                            selected.emoji,
                            selected.sentence,
                            selectedSentenceNote?.translation,
                          )
                        setSelected(null)
                      }}
                    >
                      {s.key === 'inStudy' ? 'Study' : s.label}
                    </button>
                  ))
                )}
                {activeChar ? (
                  <FavoriteButton
                    active={!!activeCharCard?.favorite}
                    word={activeChar}
                    variant="thumb"
                    disabled={!activeCharCard && !activeCharMeaning}
                    onToggle={() =>
                      void toggleStoryFavorite({
                        card: activeCharCard,
                        word: activeChar,
                        meaning: activeCharMeaning,
                        roman: activeCharPinyin,
                      })
                    }
                  />
                ) : (
                  !selected.isName && (
                    <FavoriteButton
                      active={!!selectedCard?.favorite}
                      word={selected.word}
                      variant="thumb"
                      disabled={!selectedCard && (!!selected.loading || !selected.meaning)}
                      title={
                        selectedCard?.favorite
                          ? 'Remove from favorites'
                          : selectedCard
                            ? 'Save to favorites'
                            : 'Save to deck & favorites'
                      }
                      onToggle={() =>
                        void toggleStoryFavorite({
                          card: selectedCard,
                          word: selected.word,
                          meaning: selected.meaning,
                          roman: selectedRoman,
                          emoji: selected.emoji,
                          example: selected.sentence,
                          exampleTranslation: selectedSentenceNote?.translation,
                        })
                      }
                    />
                  )
                )}
                {canRead && (
                  <button
                    className="thumb-btn icon"
                    aria-label={`Pronounce ${activeChar ?? selected.word}`}
                    onClick={() => pronounce(activeChar ?? selected.word)}
                  >
                    <Icon name="volume" />
                  </button>
                )}
                <button className="thumb-btn icon" aria-label="Close" onClick={() => setSelected(null)}>
                  ×
                </button>
              </div>
            )}
            {selectedHanChars.length > 0 && (
              <div className="sheet-tabs" role="tablist" aria-label="Word and single characters">
                <button
                  type="button"
                  role="tab"
                  aria-selected={sheetPage === 0}
                  className={`sheet-tab${sheetPage === 0 ? ' active' : ''}`}
                  onClick={() => setSheetPage(0)}
                >
                  Word
                </button>
                {selectedHanChars.map((ch, idx) => (
                  <button
                    key={ch}
                    type="button"
                    role="tab"
                    aria-selected={sheetPage === idx + 1}
                    className={`sheet-tab char${sheetPage === idx + 1 ? ' active' : ''}`}
                    onClick={() => setSheetPage(idx + 1)}
                  >
                    {ch}
                  </button>
                ))}
                <span className="sheet-swipe-hint">
                  <button
                    type="button"
                    className="sheet-nav-arrow"
                    disabled={sheetPage <= 0}
                    aria-label="Previous tab"
                    onClick={() => setSheetPage((p) => Math.max(0, p - 1))}
                  >
                    ‹
                  </button>
                  <span>swipe</span>
                  <button
                    type="button"
                    className="sheet-nav-arrow"
                    disabled={sheetPage >= selectedHanChars.length}
                    aria-label="Next tab"
                    onClick={() => setSheetPage((p) => Math.min(selectedHanChars.length, p + 1))}
                  >
                    ›
                  </button>
                </span>
              </div>
            )}
            {activeChar ? (
              <div className="char-page">
                <div className="word-sheet-word">
                  <span className="char-hero">{activeChar}</span>
                  {canRead && !thumb && (
                    <button
                      className="speak-btn"
                      title="Pronounce character"
                      aria-label={`Pronounce ${activeChar}`}
                      onClick={() => pronounce(activeChar)}
                    >
                      <Icon name="volume" />
                    </button>
                  )}
                  {activeCharRank && (
                    <span
                      className={`state-pill freq freq-${activeCharRank.band}`}
                      title={activeCharRank.hint}
                      aria-label={activeCharRank.hint}
                    >
                      {activeCharRank.label}
                    </span>
                  )}
                  {activeCharCard && (
                    <span className="s-tag added">
                      {activeCharCard.ignored
                        ? 'Ignored'
                        : activeCharCard.known
                          ? 'Known'
                          : 'In study'}
                    </span>
                  )}
                  {!thumb && (
                    <FavoriteButton
                      active={!!activeCharCard?.favorite}
                      word={activeChar}
                      className="word-sheet-fav"
                      disabled={!activeCharCard && !activeCharMeaning}
                      title={
                        activeCharCard?.favorite
                          ? 'Remove from favorites'
                          : activeCharCard
                            ? 'Save to favorites'
                            : 'Save character to deck & favorites'
                      }
                      onToggle={() =>
                        void toggleStoryFavorite({
                          card: activeCharCard,
                          word: activeChar,
                          meaning: activeCharMeaning,
                          roman: activeCharPinyin,
                        })
                      }
                    />
                  )}
                </div>
                {activeCharPinyin && <div className="word-sheet-roman">{activeCharPinyin}</div>}
                <div className="word-sheet-meaning">
                  {activeCharMeaning ||
                    (charBusy ? 'Looking up character breakdown…' : 'Single-character breakdown')}
                </div>
                {charError && !activeCharInfo && (
                  <div className="char-error-row">
                    <span className="note error-note">{charError}</span>
                    <button
                      type="button"
                      className="btn small"
                      onClick={() =>
                        void loadCharInfo(selected.word, selectedHanChars, selected.sentence)
                      }
                    >
                      Retry
                    </button>
                  </div>
                )}
                {activeCharInfo?.components && (
                  <div className="char-components">{activeCharInfo.components}</div>
                )}
                {activeCharInfo && activeCharInfo.compounds.length > 0 && (
                  <div className="char-section">
                    <div className="char-section-label">Common spoken words</div>
                    <div className="char-word-list">
                      {activeCharInfo.compounds.map((comp) => {
                        const card = cardByKey.get(defKey(comp.word))
                        const dotCls = card
                          ? card.ignored
                            ? 'ignored'
                            : card.known
                              ? 'known'
                              : 'study'
                          : 'new'
                        return (
                          <button
                            key={comp.word}
                            type="button"
                            className="char-word-row"
                            onClick={() => pronounce(comp.word)}
                          >
                            <i className={`char-dot ${dotCls}`} />
                            <span className="char-word-text">
                              {comp.word.split(activeChar).map((part, pi, arr) => (
                                <span key={pi}>
                                  {part}
                                  {pi < arr.length - 1 && (
                                    <span className="char-hl">{activeChar}</span>
                                  )}
                                </span>
                              ))}
                            </span>
                            {comp.pinyin && <span className="char-word-pinyin">{comp.pinyin}</span>}
                            <span className="char-word-meaning">{comp.meaning}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
                {activeCharRelated.length > 0 && (
                  <div className="char-section">
                    <div className="char-section-label">In your deck &amp; story</div>
                    <div className="char-word-list">
                      {activeCharRelated.map((rel) => {
                        const dotCls =
                          rel.status === 'known'
                            ? 'known'
                            : rel.status === 'inStudy'
                              ? 'study'
                              : 'new'
                        const relPinyin = romanFor(rel.word, rel.roman)
                        return (
                          <button
                            key={rel.word}
                            type="button"
                            className="char-word-row"
                            onClick={() => pronounce(rel.word)}
                          >
                            <i className={`char-dot ${dotCls}`} />
                            <span className="char-word-text">
                              {rel.word.split(activeChar).map((part, pi, arr) => (
                                <span key={pi}>
                                  {part}
                                  {pi < arr.length - 1 && (
                                    <span className="char-hl">{activeChar}</span>
                                  )}
                                </span>
                              ))}
                            </span>
                            {relPinyin && <span className="char-word-pinyin">{relPinyin}</span>}
                            <span className="char-word-meaning">{rel.meaning}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
                {!thumb && (
                  <div className="word-sheet-actions">
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => setSheetPage(0)}
                    >
                      ← {selected.word}
                    </button>
                    {!activeCharCard && activeCharMeaning && (
                      <button
                        type="button"
                        className="btn small primary"
                        onClick={() =>
                          void addWord(
                            activeChar,
                            activeCharMeaning,
                            'inStudy',
                            activeCharPinyin,
                          )
                        }
                      >
                        Add {activeChar}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn small ghost"
                      onClick={() => setSelected(null)}
                    >
                      Close
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <>
            <div className="word-sheet-word">
              {selected.emoji && (
                <span className="word-sheet-emoji" aria-hidden="true">
                  {selected.emoji}
                </span>
              )}
              {selected.word}
              {canRead && !thumb && (
                <button
                  className="speak-btn"
                  title="Pronounce"
                  aria-label={`Pronounce ${selected.word}`}
                  onClick={() => pronounce(selected.word)}
                >
                  <Icon name="volume" />
                </button>
              )}
              {selected.isName && <span className="state-pill name">name</span>}
              {selected.isNew &&
                !selected.isName &&
                !selectedInDeck &&
                !selected.loading &&
                !selected.failed && <span className="state-pill new">new</span>}
              {selectedFreq && (
                <span
                  className={`state-pill freq freq-${selectedFreq.band}`}
                  title={selectedFreq.hint}
                  aria-label={selectedFreq.hint}
                >
                  {selectedFreq.label}
                </span>
              )}
              {!thumb && !selected.isName && (
                <FavoriteButton
                  active={!!selectedCard?.favorite}
                  word={selected.word}
                  className="word-sheet-fav"
                  disabled={!selectedCard && (!!selected.loading || !selected.meaning)}
                  title={
                    selectedCard?.favorite
                      ? 'Remove from favorites'
                      : selectedCard
                        ? 'Save to favorites to study later'
                        : 'Save to deck & favorites to study later'
                  }
                  onToggle={() =>
                    void toggleStoryFavorite({
                      card: selectedCard,
                      word: selected.word,
                      meaning: selected.meaning,
                      roman: selectedRoman,
                      emoji: selected.emoji,
                      example: selected.sentence,
                      exampleTranslation: selectedSentenceNote?.translation,
                    })
                  }
                />
              )}
            </div>
            {selectedRoman && <div className="word-sheet-roman">{selectedRoman}</div>}
            <div className="word-sheet-meaning">
              {selected.loading
                ? 'Looking it up…'
                : selected.failed
                  ? 'Couldn’t fetch a definition — check your connection and tap the word again.'
                  : selected.meaning}
            </div>
            {(!thumb || sheetMore) && (
              <>
                {/* The word it's built from — the thing that makes an affixed form
                    stick ("makanya" is just "makan" wearing a suffix). One quiet
                    line under the meaning, never a second definition competing
                    with the first. */}
                {selected.root && defKey(selected.root) !== defKey(selected.word) && (
                  <div className="word-sheet-root">
                    from <b>{selected.root}</b>
                    {selected.rootMeaning && <span> — {selected.rootMeaning}</span>}
                    {selected.rootInDeck && <span className="in-deck"> · in your deck</span>}
                  </div>
                )}
                {/* How often the reader has met this word in earlier stories. A
                    climbing count is its own small reward, and "first time" says
                    this one is worth a moment. */}
                {selectedSeen != null && !selected.loading && !selected.failed && (
                  <div className="word-sheet-seen">
                    {selectedSeen === 0
                      ? 'First time you’ve met this word'
                      : selectedSeen === 1
                        ? 'Met once before, in an earlier story'
                        : `Met ${selectedSeen} times before, in earlier stories`}
                    {selectedHere >= 2 && ` · appears ${selectedHere} times in this story`}
                  </div>
                )}
                {/* A keyword-method mnemonic: the sound-alike in capitals, then
                    the picture. Kept once made, so it is the same picture every
                    time — which is what makes it one. */}
                {selectedMnemonic && (
                  <div className="word-sheet-mnemonic">
                    <span className="mnemonic-glyph" aria-hidden="true">
                      💡
                    </span>
                    <span>{selectedMnemonic.text}</span>
                  </div>
                )}
                {!selectedMnemonic && selectedIsLeech && !selected.loading && !selected.failed && (
                  <div className="word-sheet-mnemonic offer">
                    <span>
                      You keep looking this one up
                      {tapCount.get(selectedKey) ? ` — ${tapCount.get(selectedKey)} times` : ''}.
                    </span>
                    <button
                      className="btn small"
                      disabled={mnemonicBusy === selectedKey}
                      onClick={() => makeMnemonic(selected.word, selected.meaning, selectedRoman)}
                    >
                      {mnemonicBusy === selectedKey ? 'Thinking…' : '💡 Make me a mnemonic'}
                    </button>
                    {mnemonicError && <span className="mnemonic-error">{mnemonicError}</span>}
                  </div>
                )}
                {/* What the affixes on this word actually do. The word on screen is
                    already the worked example, so only the rule needs stating; the
                    canned example rides along as a tooltip. */}
                {selectedAffixes.length > 0 && (
                  <div className="word-sheet-affixes">
                    {selectedAffixes.map((a) => (
                      <div key={a.label} className="affix-row">
                        <span className="affix-label" title={a.example}>
                          {a.label}
                        </span>
                        <span className="affix-gloss" title={a.example}>
                          {a.gloss}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
            {/* The whole family of the word's root, in a panel of its own so
                the pop-up stays short. */}
            {selectedRoot && definable(selectedRoot, langCode) && (
              <button
                className="word-sheet-family-link"
                onClick={() =>
                  openFamily(selectedRoot, selected.root ? selected.rootMeaning : selected.meaning)
                }
              >
                Word family
                {(() => {
                  const n = (listedFamily(selectedRoot) ?? familyByRoot.get(selectedRoot))?.forms.length
                  return n ? ` · ${n} form${n === 1 ? '' : 's'}` : ''
                })()}
                {selectedFamily.length > 0 && ` (${selectedFamily.length} in your deck)`} ›
              </button>
            )}
            {selectedSentenceKey && (
              <>
                <button
                  className="word-sheet-sentence-link"
                  disabled={sentenceNoteBusy}
                  onClick={() => void toggleSentenceNote(selectedSentenceKey)}
                >
                  {sentenceNoteBusy
                    ? 'Translating sentence…'
                    : sentenceNoteOpen && selectedSentenceNote
                      ? 'Hide sentence translation'
                      : 'Translate & explain sentence'}
                </button>
                {sentenceNoteError && <p className="note error-note">{sentenceNoteError}</p>}
                {sentenceNoteOpen && selectedSentenceNote && (
                  <div className="word-sheet-sentence-note">
                    <div className="sentence-note-en">{selectedSentenceNote.translation}</div>
                    {selectedSentenceNote.nuance && (
                      <div className="sentence-note-nuance">{selectedSentenceNote.nuance}</div>
                    )}
                  </div>
                )}
              </>
            )}
            {thumb && selectedHasExtras && (
              <button className="word-sheet-more" onClick={() => setSheetMore((m) => !m)}>
                {sheetMore ? 'Less' : 'More'}
              </button>
            )}
            {!thumb && (
              <div className="word-sheet-actions">
                {selectedCard ? (
                  <>
                    <span className="s-tag added">
                      {selectedCard.ignored
                        ? 'Ignored ✓'
                        : selectedCard.known
                          ? selectedCard.auto === 'known'
                            ? 'Auto-known ✓'
                            : 'Known ✓'
                          : 'In study ✓'}
                    </span>
                    {/* All three statuses at once, so a word can always go back to
                        any of them — not just out of whichever one it is in. */}
                    <div className="seg-control small">
                      {WORD_STATUSES.map((s) => (
                        <button
                          key={s.key}
                          className={statusOf(selectedCard) === s.key ? 'on' : ''}
                          title={s.title}
                          onClick={() => setCardStatus([selectedCard.id], s.key)}
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    <button
                      className="btn small primary"
                      disabled={!selected.meaning}
                      onClick={() =>
                        addWord(
                          selected.word,
                          selected.meaning,
                          'inStudy',
                          selectedRoman,
                          selected.emoji,
                          selected.sentence,
                          selectedSentenceNote?.translation,
                        )
                      }
                    >
                      Add to deck
                    </button>
                    <button
                      className="btn small"
                      disabled={!selected.meaning}
                      title="Add to the deck already marked as known"
                      onClick={() =>
                        addWord(
                          selected.word,
                          selected.meaning,
                          'known',
                          selectedRoman,
                          selected.emoji,
                          selected.sentence,
                          selectedSentenceNote?.translation,
                        )
                      }
                    >
                      Add as known
                    </button>
                    <button
                      className="btn small"
                      disabled={!selected.meaning}
                      title="Not vocabulary (a name, a brand…) — add it so the story stops flagging it as new, without counting it as a word you know"
                      onClick={() =>
                        addWord(
                          selected.word,
                          selected.meaning,
                          'ignored',
                          selectedRoman,
                          selected.emoji,
                          selected.sentence,
                          selectedSentenceNote?.translation,
                        )
                      }
                    >
                      Ignore
                    </button>
                  </>
                )}
                <button className="btn small ghost" onClick={() => setSelected(null)}>
                  Close
                </button>
              </div>
            )}
              </>
            )}
          </div>
        </div>
      )}
    </>
  )
}

