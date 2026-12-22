import Dexie, { type EntityTable } from 'dexie'
import { startOfToday } from './time'

export interface Deck {
  id: number
  name: string
  language: string
  /** The language meanings, translations and notes are written in. Absent
   *  means English (see `meaningLanguage.ts`). Plain, not indexed. */
  meaningLanguage?: string
  createdAt: number
}

export type CardState = 'new' | 'learning' | 'review'

export interface Card {
  id: number
  deckId: number
  word: string
  meaning: string
  example: string
  exampleTranslation?: string
  notes?: string
  /** 1–2 emoji used as a visual mnemonic for the word. */
  emoji?: string
  /** Romanization for non-Latin scripts (Thai RTGS, pinyin, romaji…). */
  roman?: string
  createdAt: number
  /** Marked as known — excluded from study modes. */
  known?: boolean
  /** Marked as ignored — a word that shows up in stories but isn't vocabulary
   *  (brand names, place names, loanwords). It sits in the deck only so stories
   *  stop flagging it as new: out of study, and counted as neither known nor
   *  learning anywhere in the stats. Mutually exclusive with `known`. */
  ignored?: boolean
  /** Known only because the word it is a form of is (namamu, because nama
   *  is): 'known' while that holds, set and cleared by `autoKnown.ts`. 'off'
   *  once the reader has set this card's status by hand — from then on it is
   *  theirs and is never moved automatically again. */
  auto?: 'known' | 'off'
  /** When the card was last moved between in study / known / ignored, so the
   *  reader can count what changed today. Absent on cards not moved since
   *  this was tracked. Plain, non-indexed. */
  statusAt?: number
  /** How many times this word was tapped for its definition while reading a
   *  story — a "struggle" signal for sorting the deck. Plain, non-indexed. */
  lookups?: number
  /** Tagged by the learner as a favorite word to revisit and study later.
   *  Orthogonal to `known`/`ignored` so you can star any word without altering
   *  its SRS status. Plain, non-indexed. */
  favorite?: boolean
  /** Timestamp (ms) when the card was last tagged as a favorite, used to sort
   *  the Favorites list newest-first. Plain, non-indexed. */
  favoritedAt?: number
  // SRS state
  state: CardState
  due: number // timestamp ms
  interval: number // days
  ease: number
  reps: number
  lapses: number
  // FSRS state (present once a card has been graded under the FSRS scheduler)
  stability?: number
  difficulty?: number
  fsrsSteps?: number
  lastReview?: number // timestamp ms
}

export interface BankCounts {
  total: number
  new: number
  learning: number
  review: number
  known: number
}

export interface DeckReading {
  seconds: number
  words?: number
}

/** A once-a-day count of the whole word bank, so growth can be charted over
 *  time (the live tables only hold the current state). Keyed by `day`. */
export interface Snapshot extends BankCounts {
  day: number // start-of-day timestamp (ms)
  byDeck?: Record<number, BankCounts>
}

/** Time and volume of story reading on a given day. Keyed by `day`. */
export interface ReadingLog {
  day: number // start-of-day timestamp (ms)
  seconds: number
  /** Story words scrolled through. Counted once per story (see
   *  `SavedStory.wordsRead`), so re-reading doesn't inflate it. Absent on rows
   *  logged before this was tracked. */
  words?: number
  byDeck?: Record<number, DeckReading>
}

/** Seconds spent in the Listen player on a given day. Keyed by `day`. */
export interface ListeningLog {
  day: number // start-of-day timestamp (ms)
  seconds: number
  byDeck?: Record<number, number>
}

export interface Review {
  id: number
  cardId: number
  deckId: number
  grade: 'again' | 'hard' | 'good' | 'easy'
  ts: number
  /** The card's state and interval *before* this answer. Recorded so true
   *  retention (pass rate on already-learned cards) can be measured; absent
   *  on rows logged before this was tracked. Plain, non-indexed. */
  state?: CardState
  interval?: number
}

/** What the story world knows about itself: carried from part to part so a
 *  thread keeps its cast, its places and its unresolved questions straight
 *  instead of drifting. Written by the model with each part. */
export interface StoryBible {
  /** One-sentence English recap, shown as "Previously…" on the next part. */
  logline: string
  /** `secret` is what that person knows or has done that the others don't —
   *  the writer's, never shown to the reader. Missing on older bibles. */
  cast: { name: string; role: string; wants: string; secret?: string }[]
  places: string[]
  /** Established details the next part must not contradict. */
  facts: string[]
  /** Questions the story has raised and not yet answered. */
  openThreads: string[]
  /** Learn threads only: the key terms explained so far, so a later part
   *  uses them instead of explaining them again. */
  terms?: string[]
  /** Story threads with a goal only: one English sentence on how far the
   *  serial has got towards it (see `SavedStory.goal`). */
  goalProgress?: string
  /** Story threads: how the pairs that matter stand with each other right
   *  now, and which way it is moving — the slow thread a serial is followed
   *  for. The writer's, never shown. Missing on older bibles. */
  relationships?: { pair: string; standing: string }[]
  /** Story threads: small things planted in earlier parts and not yet paid
   *  off — an object, a habit, a promise, an unanswered message — so a later
   *  part can bring one back meaning more. Missing on older bibles. */
  seeds?: string[]
}

/** Narrative role of a planned novel chapter, ensuring varied pacing instead
 *  of every chapter running at the same cliffhanger cadence. */
export type NovelChapterRole =
  | 'grounding'
  | 'inciting'
  | 'slow_burn'
  | 'complication'
  | 'quiet_character'
  | 'midpoint'
  | 'aftermath'
  | 'escalation'
  | 'climax'
  | 'resolution'

export interface NovelCharacter {
  name: string
  role: string
  /** Spoiler-free intro shown to the reader in the pitch preview and Who's who. */
  publicBio: string
  /** Concrete external goal driving this person. */
  want: string
  /** Internal blind spot, flaw, or fear that causes realistic mistakes. */
  flawOrFear: string
  /** Where they begin → what tests them → how they shift across the book. */
  arc: string
  /** Target-language dialogue profile (pronouns, address terms, cadence). */
  voice: string
  /** Pre-story history that shapes subtext from Chapter 1. */
  backstory: string
}

export interface NovelSetup {
  id: string
  detail: string
  plantChapter: number
  payoffChapter: number
  meaning: string
}

export interface NovelChapterPlan {
  number: number
  role: NovelChapterRole
  intention: string
  endingFeel: string
  focusCharacters: string[]
}

export type NovelVibe =
  | 'auto'
  | 'slice_of_life'
  | 'mystery'
  | 'romance'
  | 'workplace'
  | 'comedy'
  | 'thriller'
  | 'historical'
  | 'erotica'
  | 'violent'
  | 'supernatural'

/** Static canon and living chapter roadmap for a planned V2 novel/story,
 *  stored on the root SavedStory row. */
export interface NovelBlueprint {
  bookTitle: string
  /** Spoiler-free back-cover pitch shown before Chapter 1. */
  blurb: string
  setting: string
  /** Explicit tone and scale guardrail so grounded stories don't escalate into melodrama. */
  tone: string
  centralQuestion: string
  endingDestination: string
  totalChapters: number
  vibe?: NovelVibe
  format?: StoryFormat
  pov: 'first' | 'third'
  narratorName?: string
  cast: NovelCharacter[]
  setups: NovelSetup[]
  chapters: NovelChapterPlan[]
}

export interface CharacterState {
  name: string
  situation: string
  emotionalState: string
  /** Key facts this character genuinely knows right now. */
  knows: string[]
  /** False or incomplete assumptions this character is currently acting on. */
  believesOrAssumes: string[]
  /** Secrets or feelings this character is concealing and from whom. */
  hiding: string[]
}

/** Dynamic world state snapshot recorded after each chapter, enabling full
 *  episodic memory and epistemic tracking without losing past chapters. */
export interface NovelLedger {
  chronicle: string[]
  characters: CharacterState[]
  relationships: { pair: string; standing: string; recentShift: string }[]
  setupStatus: { id: string; status: 'unplanted' | 'planted' | 'paid_off'; note?: string }[]
  openQuestions: string[]
}

export interface SceneBeat {
  setting: string
  present: string[]
  characterPositions: { name: string; sceneGoal: string; epistemicLimit: string }[]
  action: string
  shift: string
}

/** English scene-by-scene blueprint produced by the Chapter Director before
 *  target-language prose is written. */
export interface ScenePlan {
  chapterNumber: number
  role: NovelChapterRole
  outlineRevisionNote?: string
  scenes: SceneBeat[]
  endingImageOrBeat: string
  setupsTouched?: { id: string; action: 'plant' | 'payoff'; how: string }[]
}

/** What a thread is: an invented story, a real topic explained in parts, a
 *  situation-based spoken dialogue, or pasted native text. Missing on rows
 *  saved before Learn existed, which are all stories. */
export type StoryKind = 'story' | 'learn' | 'dialogue' | 'paste'

/** How the people in a thread talk. Standard is the plain spoken language a
 *  textbook teaches; casual is how people actually talk to each other day to
 *  day — for Indonesian, nggak, udah, kok, sih, Kak. Missing on rows saved
 *  before it existed, which are all standard. */
export type StoryRegister = 'standard' | 'casual' | 'friend'

/** How a novel/story is written: pure spoken script ([Scene] + Name: ...)
 *  or traditional prose with narration and quoted dialogue. */
export type StoryFormat = 'script' | 'prose'

/** Whether a thread is written in real spoken forms at all — casual talk, or
 *  the friend-narrated kind where the telling is casual too. */
export function isCasual(register: StoryRegister | undefined): boolean {
  return register === 'casual' || register === 'friend'
}

/** Where the word pop-up's buttons go on a phone — see `AppSettings.storyThumb`. */
export type StoryThumb = 'off' | 'right' | 'left'

/** Which story words get a meaning above them — see `AppSettings.storyGloss`. */
export type StoryGloss = 'off' | 'first' | 'all'

export interface SavedStory {
  id: number
  deckId: number
  title: string
  /** Written for simple mode: one sentence per paragraph, and the same number
   *  of paragraphs in `translation`. Plain, not indexed. */
  simple?: boolean
  story: string
  translation: string
  glossary: {
    word: string
    meaning: string
    isNew: boolean
    roman?: string
    emoji?: string
    root?: string
    rootMeaning?: string
    /** How common the word is, 1 (top 500) to 5 (rare) — see `FREQ_BANDS`. */
    band?: number
  }[]
  /** World state after this part — fed back when continuing. Plain. */
  bible?: StoryBible
  /** V2 Novel canon & living roadmap (root story only). Plain. */
  novel?: NovelBlueprint
  /** V2 Novel dynamic continuity snapshot after this chapter. Plain. */
  ledger?: NovelLedger
  /** V2 Novel English scene-by-scene plan used to write this chapter. Plain. */
  scenePlan?: ScenePlan
  /** The dramatic turn this part was built around. Kept so a thread doesn't
   *  reuse a turn it has already played. Plain, not indexed. Superseded by
   *  `angle`, still written and still read for stories saved before it. */
  beat?: string
  /** Turn, tone, pairing and setting rolled for this part — the four dimensions
   *  a story is built from. Kept so the next part of a thread rolls different
   *  ones. Plain, not indexed. */
  angle?: { turn: string; tone: string; bond: string; world: string }
  /** The plan's one-sentence premise, fed back so later stories can be steered
   *  away from what this one actually did. A title cannot do that job. Plain,
   *  not indexed. */
  premise?: string
  /** The plot in English, ≤50 words, shown above the text before reading so
   *  attention can go on the language rather than on decoding what happens.
   *  Absent on stories made before it existed. Plain, not indexed. */
  summary?: string
  /** Thread roots only: the reader's loose, long-running goal for the serial —
   *  where they'd like it to head over many parts. Editable when continuing.
   *  Plain, not indexed. */
  goal?: string
  /** Three short English directions the next part could take, read off this
   *  part with its bible, offered as one-tap choices at the end. Plain. */
  nextChoices?: string[]
  /** Words the learner keeps forgetting that were seeded into this part. */
  focusWords?: string[]
  /** What the reader asked to happen next in this part, if they steered it.
   *  Plain, not indexed. */
  chosen?: string
  /** Personal names of the story's characters — rendered in their own colour
   *  and excluded from new-word highlighting/chips. */
  characterNames?: string[]
  topic?: string
  /** Story or explainer — see `StoryKind`. Written on every part. */
  kind?: StoryKind
  /** Casual or standard speech — see `StoryRegister`. Written on every part;
   *  absent means standard. */
  register?: StoryRegister
  /** Learn threads, root only: the series plan, one English line per part,
   *  made before the first part was written. Plain, not indexed. */
  outline?: string[]
  /** Root story this one continues (always the first part's id) — parts are
   *  grouped under that root in the saved-stories list. Unset for standalone
   *  stories and roots. Plain property, not indexed. */
  parentId?: number
  /** Reading marker: index of the word (Nth tappable word in the story) the
   *  reader stopped at. One per story. Plain property, not indexed. */
  bookmark?: number
  /** Automatically saved scroll word index (separate from manual bookmark). Plain. */
  autoPosition?: number
  /** Cached per-sentence English translation & nuance notes, keyed by trimmed sentence. Plain. */
  sentenceNotes?: Record<string, { translation: string; nuance: string }>
  /** When the story was last opened for reading — drives the homepage
   *  "continue reading" shortcut. Plain property, not indexed. */
  lastOpenedAt?: number
  /** When the reader declared themselves done with this part. A finished story
   *  drops out of "continue reading" — otherwise the shortcut keeps offering
   *  back the thing you just closed. Plain property, not indexed. */
  finishedAt?: number
  /** High-water mark of how many words of this story have been scrolled
   *  through. Only growth past this counts towards the daily words-read
   *  total, so re-reading an old story doesn't count twice. */
  wordsRead?: number
  createdAt: number
}

/** One speaker turn of a translation dialogue. The learner sees `speaker` and
 *  `english` and writes the target line themselves; `target` is the reference
 *  rendering, kept hidden until they ask for it. */
export interface DialogueTurn {
  speaker: string
  /** The English prompt to translate. May carry square-bracket notes where
   *  English underdetermines the target ("we [you and me]"). */
  english: string
  /** One acceptable rendering in the target language — a reference, not the
   *  only right answer. */
  target: string
  /** English span → target word, from the alignment pass. `root` is the
   *  dictionary form the target word is built on (Indonesian strips its
   *  affixes: membeli → beli), which is what the half reveal shows. */
  hints: { en: string; target: string; root: string }[]
}

export interface LineGrade {
  verdict: 'right' | 'close' | 'missed' | 'skipped'
  /** What was wrong, or what was notable about a right answer. */
  note: string
  /** The learner's line, repaired — absent when nothing needed fixing. */
  corrected?: string
}

export interface TranslationGrade {
  /** Index-aligned with the session's turns. */
  lines: LineGrade[]
  overall: string
  /** The single habit worth working on next. */
  pattern?: string
}

/** How much help a learner took on one aligned word: sealed, the root's first
 *  letters, or the whole target word. */
export type Reveal = 0 | 1 | 2

export interface TranslationSession {
  id: number
  deckId: number
  title: string
  /** One English line fixing the place and who is talking. Never translated —
   *  without it half the turns would have a dozen valid renderings. */
  scene: string
  /** Grammar ceiling the dialogue was written to (1 simplest, 3 loosest). */
  level: 1 | 2 | 3
  turns: DialogueTurn[]
  /** Learner answers, index-aligned with `turns`. */
  answers: string[]
  /** Reveal state per turn, index-aligned with that turn's `hints`. */
  reveals: Reveal[][]
  /** Turns where the learner asked for the whole reference line BEFORE
   *  answering. Fed to the grader as help taken — kept strictly separate from
   *  `checked`, which every line ends up in and means nothing about effort. */
  shown: boolean[]
  /** Turns the learner has committed and compared against the reference. Their
   *  answer is locked from here on: having seen the reference, an edit would be
   *  copying rather than recall. Absent on sessions from before compare existed. */
  checked?: boolean[]
  /** Turn the learner stopped at, so a half-finished dialogue resumes. */
  at: number
  /** Deck words the dialogue actually used — coverage as fact, not hope. */
  bankWords?: string[]
  grade?: TranslationGrade
  topic?: string
  createdAt: number
  completedAt?: number
}

export interface BlacklistEntry {
  id: number
  deckId: number
  word: string
  createdAt: number
}

export type Scheduler = 'sm2' | 'fsrs'

/** The palette story word colours are picked from. Names, not hex codes — each
 *  one resolves to a `--hue-*` CSS variable carrying its own light and dark
 *  value, so a choice made in daylight still reads at night. 'plain' is the
 *  body text colour: the way to say "don't colour this kind of word at all". */
export const STORY_HUES = [
  'plain',
  'amber',
  'green',
  'teal',
  'blue',
  'violet',
  'pink',
  'red',
] as const
export type StoryHue = (typeof STORY_HUES)[number]

/** What each kind of word in a story is coloured. The four kinds are the only
 *  distinctions the reader can act on: a word is outside your bank, inside it
 *  and still being studied, a character's name, or finished with. */
export interface StoryColors {
  /** Not in your word bank at all. Also the only kind to get a background wash. */
  new: StoryHue
  /** New AND past the common-words list (beyond the 4,000 commonest, by the
   *  word or its root): too rare to be worth stopping for — read the
   *  translation instead. Same wash as new words, in its own colour. Only
   *  where the list exists (Indonesian). Absent in settings saved before it
   *  did; `storyColorVars` fills the default in. */
  rare: StoryHue
  /** In the bank and still in the study rotation. */
  study: StoryHue
  /** A character's personal name — not vocabulary. */
  name: StoryHue
  /** Marked known or ignored: nothing left to do with it. */
  known: StoryHue
}

export const DEFAULT_STORY_COLORS: StoryColors = {
  new: 'amber',
  rare: 'red',
  study: 'green',
  name: 'violet',
  known: 'plain',
}

/** A word the reader tapped for its meaning while reading, and when. The
 *  one thing the stories themselves can't tell us: a tap means the word had
 *  not stuck, and it resets the word's highlight to full colour (see
 *  `fadeLevel`). Keyed by deck and word, so one row per word per deck. */
export interface WordTap {
  deckId: number
  /** The word's `defKey`. */
  key: string
  count: number
  lastAt: number
}

/** What a family member's affixes make of the root — the headings the
 *  family panel groups by, in the order it shows them. */
export type FamilyGroup = 'doing' | 'done' | 'accidental' | 'state' | 'thing' | 'person' | 'mutual' | 'casual' | 'other'

export interface FamilyForm {
  word: string
  meaning: string
  group: FamilyGroup
  /** What the affixes do, in a few plain words — "me-: you do it". */
  affix: string
  example?: string
  exampleTranslation?: string
}

/** Every common word built on one root, asked of the model once per root and
 *  kept: a family doesn't change, and the second look should be instant and
 *  work offline. One per root per deck. */
export interface WordFamily {
  deckId: number
  /** The root's `defKey`. */
  root: string
  rootMeaning: string
  forms: FamilyForm[]
  createdAt: number
}

/** A keyword-method mnemonic the reader asked for on a word they kept
 *  looking up. Generated once and kept: the same picture every time is what
 *  makes it a memory aid, and a fresh one per tap would be a fresh thing to
 *  forget. One per word per deck. */
export interface Mnemonic {
  deckId: number
  /** The word's `defKey`. */
  key: string
  /** The word as it was shown when the mnemonic was made. */
  word: string
  /** The English sound-alike — "pin to" for pintu. */
  keyword: string
  /** The one-sentence image. */
  text: string
  createdAt: number
}

export interface AppSettings {
  key: 'app'
  apiKey: string
  reviewFront: 'word' | 'meaning'
  maskExample: boolean
  newPerSession: number
  scheduler: Scheduler
  dailyGoal: number // target reviews per day
  /** The French, audio-first screens (see `src/simple`). Unset until somebody
   *  chooses: then on, unless there are decks in other languages. */
  simpleMode?: boolean
  /** How hard simple mode's stories are. Unset means 1, the easiest. */
  simpleLevel?: 1 | 2 | 3
  /** How fast simple mode reads English. Unset means slowly. */
  simpleRate?: number
  /** Pronounce the word aloud when it appears during study. */
  autoSpeak: boolean
  /** Show the card's emoji mnemonic alongside the word during study. */
  showEmoji: boolean
  /** Let the model "think" before answering AI requests — higher quality,
   *  noticeably slower. Off by default (favours speed). */
  aiThinking: boolean
  /** App colour theme. 'system' follows the OS setting. */
  theme: 'system' | 'light' | 'dark'
  /** Reading text-size multiplier for stories (1 = default). */
  storyFontScale: number
  /** Ruby romanization above story words (non-Latin scripts): none, only
   *  new/highlighted words, or every word. */
  storyRoman: 'off' | 'new' | 'all'
  /** Faint monochrome tone marks above Chinese characters in the reader. */
  storyToneMarks: boolean
  /** Mnemonic emoji in front of the story's new and in-study words. Separate
   *  from `showEmoji`, which governs cards during study: a picture is a help
   *  on a flashcard and a distraction in a paragraph, and the reader should be
   *  able to say so per context. */
  storyEmoji: boolean
  /** Short English meanings above story words. 'first' puts one above the
   *  FIRST appearance of each new word, and nothing after: the first meeting
   *  is anchored without a tap, and every later one asks the reader to
   *  remember. 'all' puts one above every new and in-study word, every time —
   *  for reading at a level where stopping to tap would lose the thread.
   *  Saved as a boolean before 'all' existed: true meant 'first'. */
  storyGloss: StoryGloss | boolean
  /** One-handed word pop-up on phones: its buttons float up this edge of the
   *  screen, within thumb reach, over a compact panel. 'off' is the normal
   *  pop-up. Ignored on wide screens. */
  storyThumb: StoryThumb
  /** Read-aloud speed in the story reader, 1 = the voice's normal pace. */
  storyRate: number
  /** Silence between words read aloud, in ms. 0 reads each sentence whole;
   *  above it, words are spoken one at a time with this gap between them. */
  storyWordGap: number
  /** Whether the reader's "more" panel is open: the controls used less often
   *  (podcast, sentence skip, text size, speed, word gap, pop-up options).
   *  Closed, the bar is one slim row of play, progress and the marker. Was
   *  `storyControlsOpen` (default open) before the marker moved out of it. */
  storyMoreOpen: boolean
  /** Colour per kind of word in a story. */
  storyColors: StoryColors
  /** The speech last picked for a new story, so the form remembers it. */
  storyRegister: StoryRegister
  /** Preferred novel format: pure spoken script or prose with narration. */
  storyFormat: StoryFormat
  /** Target word count per chapter/story, remembered across sessions. */
  storyLength: number
  /** Book length preset (chapters: 1, 5, 10, 15), remembered across sessions. */
  storyChapters: number
  /** Preferred genre/vibe preset for new novels. */
  storyVibe: NovelVibe
  /** The Apps Script web app that writes the word bank into a Google Sheet
   *  (see `sheets.ts`). Empty = not connected. */
  sheetUrl: string
  /** When the sheet was last written successfully. 0 = never. */
  sheetLastSync: number
  /** When a save was last tried, whether or not it worked. 0 = never. */
  sheetLastAttempt: number
  /** Words written by the last successful save. */
  sheetLastCount: number
  /** Why the last save failed; empty once one succeeds. */
  sheetLastError: string
}

export const DEFAULT_SETTINGS: AppSettings = {
  key: 'app',
  apiKey: '',
  reviewFront: 'word',
  maskExample: true,
  newPerSession: 20,
  scheduler: 'sm2',
  dailyGoal: 30,
  autoSpeak: true,
  showEmoji: true,
  aiThinking: false,
  theme: 'system',
  storyFontScale: 1,
  storyRoman: 'new',
  storyToneMarks: false,
  storyEmoji: true,
  storyGloss: 'first',
  storyThumb: 'off',
  storyRate: 0.9,
  storyWordGap: 0,
  storyMoreOpen: false,
  storyColors: DEFAULT_STORY_COLORS,
  storyRegister: 'casual',
  storyFormat: 'script',
  storyLength: 2000,
  storyChapters: 5,
  storyVibe: 'auto',
  sheetUrl: '',
  sheetLastSync: 0,
  sheetLastAttempt: 0,
  sheetLastCount: 0,
  sheetLastError: '',
}

export const db = new Dexie('flashy') as Dexie & {
  decks: EntityTable<Deck, 'id'>
  cards: EntityTable<Card, 'id'>
  reviews: EntityTable<Review, 'id'>
  blacklist: EntityTable<BlacklistEntry, 'id'>
  settings: EntityTable<AppSettings, 'key'>
  stories: EntityTable<SavedStory, 'id'>
  snapshots: EntityTable<Snapshot, 'day'>
  reading: EntityTable<ReadingLog, 'day'>
  listening: EntityTable<ListeningLog, 'day'>
  translations: EntityTable<TranslationSession, 'id'>
  wordTaps: EntityTable<WordTap, 'key'>
  mnemonics: EntityTable<Mnemonic, 'key'>
  families: EntityTable<WordFamily, 'root'>
}

db.version(1).stores({
  decks: '++id, name',
  cards: '++id, deckId, due, [deckId+due], word',
})

db.version(2).stores({
  decks: '++id, name',
  cards: '++id, deckId, due, [deckId+due], word',
  reviews: '++id, cardId, deckId, ts',
  blacklist: '++id, deckId, word',
  settings: 'key',
})

db.version(3).stores({
  decks: '++id, name',
  cards: '++id, deckId, due, [deckId+due], word',
  reviews: '++id, cardId, deckId, ts',
  blacklist: '++id, deckId, word',
  settings: 'key',
  stories: '++id, deckId, createdAt',
})

db.version(4).stores({
  decks: '++id, name',
  cards: '++id, deckId, due, [deckId+due], word',
  reviews: '++id, cardId, deckId, ts',
  blacklist: '++id, deckId, word',
  settings: 'key',
  stories: '++id, deckId, createdAt',
  snapshots: 'day',
  reading: 'day',
})

db.version(5).stores({
  decks: '++id, name',
  cards: '++id, deckId, due, [deckId+due], word',
  reviews: '++id, cardId, deckId, ts',
  blacklist: '++id, deckId, word',
  settings: 'key',
  stories: '++id, deckId, createdAt',
  snapshots: 'day',
  reading: 'day',
  listening: 'day',
})

db.version(6).stores({
  decks: '++id, name',
  cards: '++id, deckId, due, [deckId+due], word',
  reviews: '++id, cardId, deckId, ts',
  blacklist: '++id, deckId, word',
  settings: 'key',
  stories: '++id, deckId, createdAt',
  snapshots: 'day',
  reading: 'day',
  listening: 'day',
  translations: '++id, deckId, createdAt',
})

// Taps while reading, one row per word per deck.
db.version(7).stores({
  decks: '++id, name',
  cards: '++id, deckId, due, [deckId+due], word',
  reviews: '++id, cardId, deckId, ts',
  blacklist: '++id, deckId, word',
  settings: 'key',
  stories: '++id, deckId, createdAt',
  snapshots: 'day',
  reading: 'day',
  listening: 'day',
  translations: '++id, deckId, createdAt',
  wordTaps: '[deckId+key], deckId',
})

// Keyword mnemonics, one row per word per deck.
db.version(8).stores({
  decks: '++id, name',
  cards: '++id, deckId, due, [deckId+due], word',
  reviews: '++id, cardId, deckId, ts',
  blacklist: '++id, deckId, word',
  settings: 'key',
  stories: '++id, deckId, createdAt',
  snapshots: 'day',
  reading: 'day',
  listening: 'day',
  translations: '++id, deckId, createdAt',
  wordTaps: '[deckId+key], deckId',
  mnemonics: '[deckId+key], deckId',
})

// Word families, one row per root per deck.
db.version(9).stores({
  decks: '++id, name',
  cards: '++id, deckId, due, [deckId+due], word',
  reviews: '++id, cardId, deckId, ts',
  blacklist: '++id, deckId, word',
  settings: 'key',
  stories: '++id, deckId, createdAt',
  snapshots: 'day',
  reading: 'day',
  listening: 'day',
  translations: '++id, deckId, createdAt',
  wordTaps: '[deckId+key], deckId',
  mnemonics: '[deckId+key], deckId',
  families: '[deckId+root], deckId',
})

// Version 10 added a store for AI-voice podcast audio, since removed. A device
// that ran it holds version 10, and an app declaring less would refuse to open
// its database at all — so the history goes on, and this step drops the
// audio that store held.
db.version(11).stores({
  decks: '++id, name',
  cards: '++id, deckId, due, [deckId+due], word',
  reviews: '++id, cardId, deckId, ts',
  blacklist: '++id, deckId, word',
  settings: 'key',
  stories: '++id, deckId, createdAt',
  snapshots: 'day',
  reading: 'day',
  listening: 'day',
  translations: '++id, deckId, createdAt',
  wordTaps: '[deckId+key], deckId',
  mnemonics: '[deckId+key], deckId',
  families: '[deckId+root], deckId',
  podcastClips: null,
})

/** Record a tap on a word while reading. */
export async function recordWordTap(deckId: number, key: string): Promise<void> {
  const now = Date.now()
  await db.transaction('rw', db.wordTaps, async () => {
    const cur = await db.wordTaps.get([deckId, key] as unknown as string)
    await db.wordTaps.put({ deckId, key, count: (cur?.count ?? 0) + 1, lastAt: now })
  })
}

/** Update a day's reading log atomically without clobbering sibling decks or
 *  losing words/seconds across deck switches mid-day. */
export function bumpReading(
  day: number,
  patch: { deckId?: number; addSeconds?: number; addWords?: number },
): Promise<void> {
  const addSecs = Math.max(0, patch.addSeconds ?? 0)
  const addWords = Math.max(0, patch.addWords ?? 0)
  return db.transaction('rw', db.reading, async () => {
    const row = await db.reading.get(day)
    const nextByDeck: Record<number, DeckReading> | undefined =
      patch.deckId !== undefined
        ? {
            ...(row?.byDeck ?? {}),
            [patch.deckId]: {
              seconds: (row?.byDeck?.[patch.deckId]?.seconds ?? 0) + addSecs,
              words: (row?.byDeck?.[patch.deckId]?.words ?? 0) + addWords,
            },
          }
        : row?.byDeck
    await db.reading.put({
      day,
      seconds: (row?.seconds ?? 0) + addSecs,
      words: (row?.words ?? 0) + addWords,
      ...(nextByDeck ? { byDeck: nextByDeck } : {}),
    })
  })
}

/** Update a day's listening log atomically with per-deck breakdown. */
export function bumpListening(day: number, deckId: number, addSeconds: number): Promise<void> {
  const add = Math.max(0, addSeconds)
  if (add <= 0) return Promise.resolve()
  return db.transaction('rw', db.listening, async () => {
    const row = await db.listening.get(day)
    const nextByDeck = {
      ...(row?.byDeck ?? {}),
      [deckId]: (row?.byDeck?.[deckId] ?? 0) + add,
    }
    await db.listening.put({
      day,
      seconds: (row?.seconds ?? 0) + add,
      byDeck: nextByDeck,
    })
  })
}

function summarizeBank(cards: Card[]): BankCounts {
  return {
    total: cards.length,
    new: cards.filter((c) => inRotation(c) && c.state === 'new').length,
    learning: cards.filter((c) => inRotation(c) && c.state === 'learning').length,
    review: cards.filter((c) => inRotation(c) && c.state === 'review').length,
    known: cards.filter((c) => c.known).length,
  }
}

/** Record (or refresh) today's word-bank snapshot. Idempotent — one row per
 *  day, overwritten with the latest counts each time it runs. */
export async function recordDailySnapshot(): Promise<void> {
  // Ignored words aren't vocabulary — they never enter the bank counts.
  const [rawCards, decks] = await Promise.all([db.cards.toArray(), db.decks.toArray()])
  const cards = rawCards.filter((c) => !c.ignored)
  const grouped = new Map<number, Card[]>()
  for (const d of decks) grouped.set(d.id, [])
  for (const c of cards) {
    const list = grouped.get(c.deckId)
    if (list) list.push(c)
    else grouped.set(c.deckId, [c])
  }
  const byDeck: Record<number, BankCounts> = {}
  for (const [id, list] of grouped) {
    byDeck[id] = summarizeBank(list)
  }
  await db.snapshots.put({
    day: startOfToday(),
    ...summarizeBank(cards),
    byDeck,
  })
}

/** Cards that take part in study: neither marked known nor ignored. Everything
 *  that counts due cards, new cards or learning states goes through this. */
export function inRotation(c: Card): boolean {
  return !c.known && !c.ignored
}

/** Where a word sits, from the learner's point of view — the one vocabulary of
 *  status shared by the deck list, the story reader and the export filters.
 *  'inStudy' is every card the scheduler is driving, whatever SRS state it
 *  happens to be in: new, learning and review are the scheduler's business,
 *  not a label the reader has to choose between. */
export type WordStatus = 'inStudy' | 'known' | 'ignored'

export function statusOf(c: Card): WordStatus {
  if (c.ignored) return 'ignored'
  if (c.known) return 'known'
  return 'inStudy'
}

/** The fields that move a card to `status`. The two out-of-study flags are
 *  always written together, so a card can never end up as both. The scheduler
 *  state is never touched: the way out of a state is to answer the card. */
export function statusPatch(status: WordStatus): Partial<Card> {
  return { known: status === 'known', ignored: status === 'ignored', statusAt: Date.now() }
}

/** Move cards between statuses. The one writer for the whole app — except
 *  `autoKnown.ts`, which marks forms of known words. A card it marked that
 *  the reader now sets by hand becomes the reader's (`auto: 'off'`). */
export async function setCardStatus(ids: number[], status: WordStatus): Promise<void> {
  const patch = statusPatch(status)
  await db.cards
    .where('id')
    .anyOf(ids)
    .modify((c) => {
      Object.assign(c, patch)
      if (c.auto === 'known') c.auto = 'off'
    })
}

/** Fields that set or clear a card's favorite flag. */
export function favoritePatch(favorite: boolean): Partial<Card> {
  return favorite
    ? { favorite: true, favoritedAt: Date.now() }
    : { favorite: false, favoritedAt: undefined }
}

/** Tag or untag cards as favorites without touching their study status or schedule. */
export async function setCardFavorite(ids: number[], favorite: boolean): Promise<void> {
  const patch = favoritePatch(favorite)
  await db.cards
    .where('id')
    .anyOf(ids)
    .modify((c) => {
      c.favorite = patch.favorite
      if (favorite) c.favoritedAt = patch.favoritedAt
      else delete c.favoritedAt
    })
}

export function newCardDefaults(): Pick<
  Card,
  'state' | 'due' | 'interval' | 'ease' | 'reps' | 'lapses' | 'createdAt'
> {
  return {
    state: 'new',
    due: Date.now(),
    interval: 0,
    ease: 2.5,
    reps: 0,
    lapses: 0,
    createdAt: Date.now(),
  }
}
