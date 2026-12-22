import {
  db,
  isCasual,
  type Deck,
  type FamilyForm,
  type FamilyGroup,
  type StoryBible,
  type StoryFormat,
  type StoryKind,
  type StoryRegister,
} from './db'
import {
  EN_ACCEPTANCE,
  EN_GLOSS_RULE,
  EN_LEVELS,
  EN_SPOKEN_RULES,
  EN_STORY_BANNED,
} from './englishRules'
import { DEFAULT_MEANING_LANGUAGE, isEnglish, meaningLanguageOf, withArticle } from './meaningLanguage'
import { langCodeFor } from './speech'
import { countWords, defKey, splitSentences, tokenizeWords } from './text'

export interface Suggestion {
  word: string
  meaning: string
  example: string
  exampleTranslation: string
  emoji?: string
  /** Romanization, present for languages not written in the Latin alphabet. */
  roman?: string
}

/** Whether the user has opted into slower, higher-quality "thinking" for AI
 *  calls. Read straight from the settings store so callers don't have to thread
 *  it through. Defaults to off (fast) if unset or unreadable. */
async function thinkingEnabled(): Promise<boolean> {
  try {
    return !!(await db.settings.get('app'))?.aiThinking
  } catch {
    return false
  }
}

/** What one model call actually did, as reported by the server. Attached to the
 *  trace so a slow or failed generation can be read after the fact. */
export interface CallMeta {
  model?: string
  thinking?: object | string
  /** Time the server spent on the upstream call, excluding our own network hop. */
  ms?: number
  promptTokens?: number
  outputTokens?: number
  /** Reasoning tokens burned before any output — usually why a call was slow. */
  thoughtTokens?: number
  finishReason?: string
  /** How many calls the pass took, when it was split into parallel pieces. */
  passes?: number
  /** Whether the server had to fall back to its second model. */
  rescued?: boolean
}

/** Which job a call is for, and how hard the model thinks about it. `plan` is
 *  story architecture & chapter direction; `story` is the creative prose call;
 *  everything else is `fast` work over text that already exists. The server maps
 *  all three to pinned models (see api/generate.ts). */
export type Tier = 'plan' | 'story' | 'fast'
export type Effort = 'minimal' | 'medium' | 'high'

/** All AI calls go through our /api/generate proxy — the Gemini key lives
 *  server-side, and so does the fallback to a second model. */
export async function callGeminiJson<T>(
  prompt: string,
  schema: object,
  opts: {
    tier?: Tier
    effort?: Effort
    /** Name for this call in the server log and the on-screen trace. */
    label?: string
    /** How long the server may spend on this call. Small asks say so, so their
     *  failures come back in time to be retried rather than eating the whole
     *  budget on one attempt. Omitted means the server's full budget. */
    budgetMs?: number
    /** How many times to attempt this call. Only worth more than one where the
     *  ask is small enough that a second attempt still fits — see `budgetMs`. */
    tries?: number
    onMeta?: (meta: CallMeta) => void
  } = {},
): Promise<T> {
  const tries = Math.max(1, opts.tries ?? 1)
  for (let attempt = 1; attempt < tries; attempt++) {
    try {
      return await postJson<T>(prompt, schema, opts)
    } catch (e) {
      if (!worthRetrying(e)) throw e
      console.warn(`[story] ${opts.label ?? 'call'} attempt ${attempt} failed — retrying`, e)
      // A moment's pause: coming straight back at a loaded model makes it worse.
      await new Promise((r) => setTimeout(r, 500 * attempt))
    }
  }
  return postJson<T>(prompt, schema, opts)
}

async function postJson<T>(
  prompt: string,
  schema: object,
  opts: {
    tier?: Tier
    effort?: Effort
    label?: string
    budgetMs?: number
    onMeta?: (meta: CallMeta) => void
  },
): Promise<T> {
  const thinking = await thinkingEnabled()
  let res: Response
  try {
    res = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        schema,
        thinking,
        tier: opts.tier ?? 'fast',
        effort: opts.effort,
        label: opts.label,
        budgetMs: opts.budgetMs,
      }),
    })
  } catch {
    // Offline is the ordinary case here (a plane, a tunnel), and it deserves a
    // plainer explanation than the dev-setup one.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('You’re offline — this needs a connection.')
    }
    const isLocal =
      typeof window !== 'undefined' &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
    if (isLocal) {
      throw new Error(
        'Could not reach the AI endpoint. If you are running locally, use `npm run dev:vercel` so the API functions are served.',
      )
    }
    throw new Error(
      'Connection lost while waiting for the server — if you switched apps or locked your screen, keep Flashy open and try again.',
    )
  }
  if (!res.ok) {
    let message = `Request failed (${res.status})`
    try {
      const err = await res.json()
      message = err?.error ?? message
    } catch {
      /* keep generic message */
    }
    throw new ApiError(res.status, message)
  }
  const body = await res.json()
  if (body.meta) opts.onMeta?.(body.meta as CallMeta)
  return body.data as T
}

/** One pass of a story generation, as it happens. The UI renders these live and
 *  they are logged to the console when each finishes, so a generation that is
 *  slow or dies partway can be read rather than guessed at. */
export interface StoryStep {
  key: string
  label: string
  startedAt: number
  /** Wall-clock for the step, set when it finishes. */
  ms?: number
  ok?: boolean
  /** What the step produced, in the terms that matter — words, beats, entries. */
  detail?: string
  error?: string
  meta?: CallMeta
}

const CARDS_ITEM_PROPS = {
  word: { type: 'STRING' },
  meaning: { type: 'STRING' },
  example: { type: 'STRING' },
  exampleTranslation: { type: 'STRING' },
  emoji: { type: 'STRING' },
  roman: { type: 'STRING' },
}

const CARDS_ITEM_REQUIRED = ['word', 'meaning', 'example', 'exampleTranslation', 'emoji']

export function cardsSchemaFor(language: string) {
  return {
    type: 'OBJECT',
    properties: {
      cards: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: CARDS_ITEM_PROPS,
          required: requiresRoman(language)
            ? [...CARDS_ITEM_REQUIRED, 'roman']
            : CARDS_ITEM_REQUIRED,
        },
      },
    },
    required: ['cards'],
  }
}

/** Spoken Mainland Mandarin guardrails: keep away from stiff 书面语 and push
 *  authentic conversational 口语 verbs, complements, connectors, and particles. */
export const ZH_SPOKEN_RULES = [
  `Use authentic modern Mainland spoken Mandarin (口语) — everyday spoken verbs and complements (e.g. 搞定、折腾、凑合、划算、靠谱、弄一下、看一下、说白了、反正、顺便、那行、没事儿、差不多、搞不好), and natural modal particles (嘛、呗、呢、吧、啊) where people actually say them.`,
  `Avoid stiff written/textbook phrasing (书面语 such as 然而、因此、十分、进行、于是、非常感谢您的理解) unless a service worker is being politely formal at a counter.`,
]

export type CardLevel = 'basics' | 'colloquial' | 'domain'

export const CARD_LEVELS: { id: CardLevel; label: string; zhLabel: string; hint: string }[] = [
  {
    id: 'basics',
    label: 'Everyday basics',
    zhLabel: 'Everyday basics',
    hint: 'Common foundational words at your deck’s level.',
  },
  {
    id: 'colloquial',
    label: 'Conversational',
    zhLabel: 'Real 口语',
    hint: 'Skip basics — natural spoken verbs, fillers, and phrasing locals actually use.',
  },
  {
    id: 'domain',
    label: 'Situation & nuance',
    zhLabel: 'Situation 口语',
    hint: 'Skip basics — specific terms, counter/service vocab, and realistic expressions for this topic.',
  },
]

export function buildGenerateCardsPrompt(opts: {
  deck: Deck
  existingWords: string[]
  blacklistedWords: string[]
  topic?: string
  count?: number
  level?: CardLevel
}): string {
  const { deck, existingWords, blacklistedWords, topic, count = 20, level = 'basics' } = opts
  const native = meaningLanguageOf(deck)
  const langCode = langCodeFor(deck.language)
  const exclusions = [...existingWords, ...blacklistedWords]

  const topicLine = topic?.trim()
    ? `All words must relate to this topic or situation: "${topic.trim()}".`
    : level === 'basics'
      ? `Pick genuinely useful, common words a learner should know, at a difficulty consistent with the existing deck.`
      : `Pick genuinely useful conversational words and spoken expressions a learner hears in daily life.`

  const levelLines: string[] = []
  if (level === 'colloquial') {
    levelLines.push(
      `LEARNER LEVEL — the learner is already conversational. Skip elementary/textbook basics and focus on natural spoken words, colloquial verbs, discourse markers, and everyday phrasing native speakers actually say out loud.`,
    )
    if (langCode === 'zh') {
      levelLines.push(
        `Skip HSK 1–3 basics (such as 医院、医生、喜欢、工作、朋友、觉得、可以). Prefer real 口语 words and spoken chunks.`,
      )
    }
  } else if (level === 'domain') {
    levelLines.push(
      `LEARNER LEVEL — the learner is already conversational and wants high-value vocabulary specific to this exact real-world situation. Skip generic beginner words and prioritize practical domain terms, counter/service terminology, and natural spoken phrases locals actually say in that setting.`,
    )
    if (langCode === 'zh') {
      levelLines.push(
        `Skip obvious HSK 1–3 basics (such as 医院、医生、健身房、喜欢、可以). Focus on what people actually need to understand and say in this situation.`,
      )
    }
  }

  return [
    `Generate ${count} vocabulary flashcards for a learner of ${deck.language}.`,
    `The deck is called "${deck.name}". Meanings and example translations are in ${native}.`,
    topicLine,
    ...levelLines,
    `Each card needs: the word in ${deck.language}, a concise ${native} meaning, a natural example sentence in ${deck.language} that uses the word, ${withArticle(native)} translation of that sentence, and an "emoji" field with 1-2 emoji that visually evoke the word's meaning (a memory aid).`,
    `Use casual, everyday conversational ${deck.language} — the register people actually speak in daily life, not formal or literary language.`,
    ...(langCode === 'zh' ? ZH_SPOKEN_RULES : []),
    langCode === 'en'
      ? `Give verbs in their plain form ("go", not "went" or "to go") and nouns in the singular without an article. Common phrasal verbs and fixed expressions ("look for", "by the way") are welcome as entries of their own.`
      : '',
    ROMAN_RULE(deck.language, 'each word'),
    exclusions.length > 0
      ? `Do NOT include any of these words (already known or unwanted): ${exclusions.join(', ')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n')
}

export async function generateCards(opts: {
  deck: Deck
  existingWords: string[]
  blacklistedWords: string[]
  topic?: string
  count?: number
  level?: CardLevel
}): Promise<Suggestion[]> {
  const { existingWords, blacklistedWords } = opts
  const exclusions = [...existingWords, ...blacklistedWords]
  const prompt = buildGenerateCardsPrompt(opts)

  const parsed = await callGeminiJson<{ cards: Suggestion[] }>(prompt, cardsSchemaFor(opts.deck.language))

  // Belt-and-suspenders: filter exclusions client-side too
  const excluded = new Set(exclusions.map((w) => w.trim().toLowerCase()))
  return parsed.cards.filter((c) => c.word && !excluded.has(c.word.trim().toLowerCase()))
}

const EMOJI_SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          word: { type: 'STRING' },
          emoji: { type: 'STRING' },
        },
        required: ['word', 'emoji'],
      },
    },
  },
  required: ['items'],
}

/** Pick 1–2 mnemonic emoji for each word. Returns a lowercase word → emoji map. */
export async function generateEmojis(
  deck: Deck,
  words: { word: string; meaning: string }[],
): Promise<Map<string, string>> {
  const prompt = [
    `For each ${deck.language} vocabulary word below, pick 1-2 emoji that best visually evoke its meaning, as a memory aid for a language learner.`,
    `Prefer concrete, instantly recognizable emoji over abstract ones. Return every word exactly as given, each with its emoji.`,
    `Words:`,
    ...words.map((w) => `${w.word} — ${w.meaning}`),
  ].join('\n')

  const parsed = await callGeminiJson<{ items: { word: string; emoji: string }[] }>(
    prompt,
    EMOJI_SCHEMA,
  )
  const map = new Map<string, string>()
  for (const item of parsed.items) {
    if (item.word && item.emoji) map.set(item.word.trim().toLowerCase(), item.emoji.trim())
  }
  return map
}

const EXAMPLES_SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          word: { type: 'STRING' },
          example: { type: 'STRING' },
          exampleTranslation: { type: 'STRING' },
        },
        required: ['word', 'example', 'exampleTranslation'],
      },
    },
  },
  required: ['items'],
}

export interface GeneratedExample {
  example: string
  exampleTranslation: string
}

/** Write an example sentence (plus its English translation) for each word.
 *  Returns a lowercase word → sentence map, like `generateEmojis`. */
export async function generateExamples(
  deck: Deck,
  words: { word: string; meaning: string }[],
): Promise<Map<string, GeneratedExample>> {
  const native = meaningLanguageOf(deck)
  const prompt = [
    `For each ${deck.language} vocabulary word below, write one natural example sentence in ${deck.language} that uses the word, plus ${withArticle(native)} translation of that sentence.`,
    `Use casual, everyday conversational ${deck.language} — the register people actually speak in daily life, not formal or literary language.`,
    `Keep sentences short (roughly 6–12 words) and make the word's meaning clear from the context. Use the word in the exact sense given.`,
    `Return every word exactly as given, each with its sentence.`,
    `Words:`,
    ...words.map((w) => `${w.word} — ${w.meaning}`),
  ].join('\n')

  const parsed = await callGeminiJson<{
    items: { word: string; example: string; exampleTranslation: string }[]
  }>(prompt, EXAMPLES_SCHEMA)
  const map = new Map<string, GeneratedExample>()
  for (const item of parsed.items) {
    if (item.word && item.example)
      map.set(item.word.trim().toLowerCase(), {
        example: item.example.trim(),
        exampleTranslation: (item.exampleTranslation ?? '').trim(),
      })
  }
  return map
}

export interface GlossaryEntry {
  word: string
  meaning: string
  isNew: boolean
  /** Romanization, present for languages not written in the Latin alphabet. */
  roman?: string
  /** 1–2 mnemonic emoji, on content words concrete enough to picture. */
  emoji?: string
  /** The base word this one is built from ("makanya" → "makan"), when the
   *  surface form is derived or inflected. Absent when the word IS its base. */
  root?: string
  /** What that base word means on its own. */
  rootMeaning?: string
  /** How common the word is, 1 (top 500) to 5 (rare) — see `FREQ_BANDS`. */
  band?: number
}

/** Shared instruction for the two fields that exist to make a word stick: an
 *  emoji to picture it by, and the base word it was built from. Both are
 *  optional on purpose — an emoji forced onto "however" is noise, and a root
 *  that just repeats the word is worse than none. */
/** The frequency bands a word can be placed in. Mirrors `VOCAB_BANDS`, so
 *  the badge in the dictionary and the difficulty dial on the story form
 *  speak the same scale. A model's placement is an estimate, but a usefully
 *  honest one: it has read enough of the language to know "rumah" is not
 *  "rumpun", and that is all the badge needs to say — whether this word is
 *  worth a card, or a curiosity to let go of. */
export const FREQ_BANDS: { band: number; label: string; hint: string }[] = [
  { band: 1, label: 'top 500', hint: 'among the 500 commonest words — worth knowing cold' },
  { band: 2, label: 'top 1,000', hint: 'everyday conversation — well worth a card' },
  { band: 3, label: 'top 2,000', hint: 'ordinary vocabulary — worth a card' },
  { band: 4, label: 'top 4,000', hint: 'a fuller vocabulary — useful, not urgent' },
  { band: 5, label: 'rare', hint: 'uncommon — fine to look up and let go' },
]

function FREQ_RULE(language: string): string {
  return `Give every entry a "band" — how common the word is in everyday ${language}, as an integer: 1 if it is among the 500 most frequent words, 2 within the top 1,000, 3 within the top 2,000, 4 within the top 4,000, 5 if rarer than that. Judge the dictionary form's frequency, not the inflected one's. Personal names get 5.`
}

function MEMORY_RULE(language: string, native: string): string {
  const eg =
    langCodeFor(language) === 'en'
      ? `e.g. "went" from "go", "children" from "child", "careful" from "care"`
      : `e.g. Indonesian "makanya" from "makan" (to eat), "berjalan" from "jalan" (road, to walk)`
  return [
    `Give an "emoji" field (1-2 emoji) ONLY to content words concrete enough to picture instantly — a thing, an action, a vivid quality. Leave it off function words, names, numbers, and abstractions no emoji really depicts.`,
    `Where a word is derived or inflected from a simpler ${language} base word, give "root" (that base word, in its dictionary form) and "rootMeaning" (its ${native} meaning) — ${eg}. Omit both when the word already IS its own base, or when the base is not itself a real ${language} word.`,
  ].join('\n')
}

/** Casual speech is where a learner meets forms no dictionary entry leads
 *  with, and "no, not" for nggak hides that it is the tidak they already know.
 *  Naming the standard form links the two. */
function CASUAL_FORM_RULE(language: string): string {
  const code = langCodeFor(language)
  const eg =
    code === 'id'
      ? ` — e.g. "nggak": "no, not (casual for tidak)", "udah": "already (casual for sudah)"`
      : code === 'en'
        ? ` — e.g. "gonna" ends with "(casual for going to)". Ordinary contractions (don't, it's) are not casual forms`
        : ''
  return `Where a word is a casual spoken form of a more standard ${language} word, end its meaning with "(casual for <standard form>)"${eg}.`
}

const NON_LATIN_CODES = new Set([
  'zh',
  'yue',
  'ja',
  'ko',
  'th',
  'ru',
  'uk',
  'ar',
  'hi',
  'el',
  'he',
  'ml',
])

/** Said once more, plainly, where a prompt asks for free text without naming
 *  its language: left unsaid, a prompt written in English is answered in it.
 *  Empty for English, so those prompts are unchanged. */
export function NATIVE_RULE(native: string, what: string): string {
  return isEnglish(native) ? '' : `LANGUAGE OF YOUR ANSWER — write ${what} in ${native}, not in English.`
}

export function requiresRoman(language: string): boolean {
  const code = langCodeFor(language)
  return code !== null && NON_LATIN_CODES.has(code)
}

/** Shared instruction for the "roman" field: standard learner romanization for
 *  non-Latin scripts, omitted entirely for Latin ones. */
function ROMAN_RULE(language: string, what: string): string {
  if (langCodeFor(language) === 'zh') {
    return `ALWAYS give ${what} a non-empty "roman" field with Hanyu Pinyin including tone marks (e.g. "fúwùyuán", "bù hǎoyìsi"), never omitting tone marks or leaving it blank.`
  }
  return `If ${language} is NOT written in the Latin alphabet (e.g. Thai, Chinese, Japanese, Korean, Russian, Arabic…), give ${what} a "roman" field with its romanization, using the standard learner system for the language (Thai: Royal Thai General System with tone-friendly vowels; Chinese: Hanyu Pinyin with tone marks; Japanese: Hepburn; Korean: Revised Romanization). If ${language} uses the Latin alphabet, omit the "roman" field entirely.`
}

export interface Story {
  title: string
  story: string
  translation: string
  glossary: GlossaryEntry[]
  characterNames: string[]
  bible: StoryBible
  /** The plot in English, at most `SUMMARY_MAX_WORDS`, shown before the text.
   *  Also fed back as `avoidThemes` on later stories — a title says nothing
   *  about what a story actually did, which is the part that repeats. */
  summary?: string
  /** Learn threads: the series plan, returned with the first part only. */
  outline?: string[]
  /** Story threads: three short English directions the next part could take. */
  nextChoices?: string[]
}

const GLOSSARY_ITEM_PROPS = {
  word: { type: 'STRING' },
  meaning: { type: 'STRING' },
  isNew: { type: 'BOOLEAN' },
  roman: { type: 'STRING' },
  emoji: { type: 'STRING' },
  root: { type: 'STRING' },
  rootMeaning: { type: 'STRING' },
  band: { type: 'INTEGER' },
}

const GLOSSARY_ITEM_REQUIRED = ['word', 'meaning', 'isNew']

export function glossarySchemaFor(language: string) {
  return {
    type: 'OBJECT',
    properties: {
      glossary: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: GLOSSARY_ITEM_PROPS,
          required: requiresRoman(language)
            ? [...GLOSSARY_ITEM_REQUIRED, 'roman']
            : GLOSSARY_ITEM_REQUIRED,
        },
      },
    },
    required: ['glossary'],
  }
}

/** The writing call's shape: a title and the story, nothing else. Every other
 *  thing a story needs — translation, glossary, names, the bible — is read off
 *  the finished text by its own pass, so the one creative call spends all of
 *  its attention on the story. */
export const STORY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    story: { type: 'STRING' },
  },
  required: ['title', 'story'],
}

const BIBLE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    characterNames: { type: 'ARRAY', items: { type: 'STRING' } },
    bible: {
      type: 'OBJECT',
      properties: {
        logline: { type: 'STRING' },
        cast: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              name: { type: 'STRING' },
              role: { type: 'STRING' },
              wants: { type: 'STRING' },
              secret: { type: 'STRING' },
            },
            required: ['name', 'role', 'wants'],
          },
        },
        places: { type: 'ARRAY', items: { type: 'STRING' } },
        facts: { type: 'ARRAY', items: { type: 'STRING' } },
        openThreads: { type: 'ARRAY', items: { type: 'STRING' } },
        terms: { type: 'ARRAY', items: { type: 'STRING' } },
      },
      required: ['logline', 'cast', 'places', 'facts', 'openThreads'],
    },
  },
  required: ['characterNames', 'bible'],
}

/** The prose half of a story: the text, and the record of its world.
 *  Translation, summary and glossary are added afterwards, each by its own pass. */
export type StoryProse = Omit<Story, 'glossary' | 'translation' | 'summary'>

/** What the writing call returns, before any other pass has read it. */
export type StoryDraft = Pick<Story, 'title' | 'story'>

/** How hard the story's vocabulary may be.
 *
 *  This replaced a "at most N% of the content words may be new" quota, which
 *  asked the model for the one thing it cannot do: count content words as it
 *  writes, diff each against a several-hundred-word bank, and hold a running
 *  ratio. Nothing measured the result either, so the number was simply ignored
 *  — a story asked for 2% new words came back with a tenth of its vocabulary
 *  outside the bank, and a plot to match.
 *
 *  A frequency band asks for a register instead. It applies at each individual
 *  word choice, locally, with no bookkeeping, and it is a register the model
 *  has seen an enormous amount of: graded readers, CEFR-levelled material,
 *  simple-language encyclopaedias. It cannot promise that word #1001 never
 *  appears — but a miss at this level is another easy word, where a missed
 *  quota was a story the reader could not read at all. */
export type VocabLevel = 1 | 2 | 3 | 4

export interface VocabBand {
  level: VocabLevel
  /** Button label in the story form. */
  label: string
  /** Size of the frequency band, in words — quoted to the model directly. */
  commonWords: number
  /** CEFR level. An anchor the model knows by name, and on its own a stronger
   *  signal than the word count: "A2" is a register it has read; "the top 1000
   *  words of Indonesian" is a list it does not actually hold. */
  cefr: string
  /** What picking this feels like to read. */
  hint: string
}

export const VOCAB_BANDS: VocabBand[] = [
  {
    level: 1,
    label: 'Simplest',
    commonWords: 500,
    cefr: 'CEFR A1',
    hint: 'Only the most basic everyday words, in short plain sentences.',
  },
  {
    level: 2,
    label: 'Easy',
    commonWords: 1000,
    cefr: 'CEFR A2',
    hint: 'The words of ordinary daily conversation — a beginner graded reader.',
  },
  {
    level: 3,
    label: 'Medium',
    commonWords: 2000,
    cefr: 'CEFR B1',
    hint: 'Everyday vocabulary with room for a little more range.',
  },
  {
    level: 4,
    label: 'Richer',
    commonWords: 4000,
    cefr: 'CEFR B2',
    hint: 'A fuller vocabulary — expect words you have not met.',
  },
]

/** Easy by default: the band someone reading a story built from their own word
 *  bank actually wants. */
export const DEFAULT_VOCAB_LEVEL: VocabLevel = 2

export function bandFor(level: VocabLevel): VocabBand {
  return VOCAB_BANDS.find((b) => b.level === level) ?? VOCAB_BANDS[1]
}

/** Bookish Indonesian: the register a model slides into when it is asked for a
 *  "story" rather than for speech. The generic register line asks for casual
 *  language and names one example (aku/saya), which turned out not to reach any
 *  of these. Every item here is a form that actually came back in a story
 *  generated at the easiest band. */
const ID_STORY_BANNED = [
  `Never use the honorific "beliau" — "dia" for everyone, whatever their age or standing.`,
  `Never use "tersebut" or other written-register back-references. Repeat the noun, or use "itu".`,
  `Never use written-register connectives: sehingga, namun, oleh karena itu, adapun, dengan demikian, seraya, sembari.`,
  `Never use reduplication for plurals or for "the gaps in" (buku-buku, sela-sela) — say it a plainer way.`,
  `Take the commonest synonym every single time, never the more exact or more elegant one: "tiba-tiba" not "mendadak", "sepi" not "sunyi", "melihat" not "menatap", "orang tua" not "tetua", "pintu" not "gerbang", "tas" not "ransel", "keluar dari" not "menyembul".`,
]

/** The vocabulary rules for the simplify pass: a ceiling on which words may
 *  exist at all, never a quota over how many are new. Only the edit gets these —
 *  enforced while writing, they bend the prose.
 *
 *  Narration is named because the dialogue came back simple and the prose
 *  around it did not. There is deliberately no rule against specific detail:
 *  an earlier one told the editor to swap a detail for a plainer one, and the
 *  details were the part of the story worth keeping. A hard word for a thing
 *  becomes a few easy words for the same thing. */
function vocabSpec(language: string, band: VocabBand): string {
  const rules = [
    `Keep to the ${band.commonWords} most common words of ${language} — the everyday words a native speaker uses in ordinary conversation, the vocabulary of a graded reader at this level.`,
    `Whenever a word would be literary, formal, technical, bookish or merely uncommon, it is out of bounds: say the same thing with a plainer word, or with several simple words in place of one hard one. A story that says something a little more plainly than you intended is correct; a story with a word the reader cannot read is not.`,
    `Where two words mean nearly the same thing, always take the commoner one — the word a child would use, not the more precise or more literary one.`,
    `This applies to NARRATION as much as to dialogue. Narration is where hard words creep back in once the dialogue is simple.`,
    `Test every word: would someone a few months into learning ${language} know it? If not, replace it.`,
  ]
  if (langCodeFor(language) === 'id') rules.push(...ID_STORY_BANNED)
  if (langCodeFor(language) === 'en') rules.push(...EN_STORY_BANNED)
  return [
    `VOCABULARY — ${band.cefr}.`,
    ...rules.map((r) => `• ${r}`),
  ].join('\n')
}

const EXTEND_SCHEMA = {
  type: 'OBJECT',
  properties: { story: { type: 'STRING' } },
  required: ['story'],
}

const TRANSLATION_SCHEMA = {
  type: 'OBJECT',
  properties: { translation: { type: 'STRING' } },
  required: ['translation'],
}

/** Longest the plot summary may run. Short enough to be read before the
 *  story without becoming a second story. */
export const SUMMARY_MAX_WORDS = 50

/** What one chunked call gets, and the reason it gets less than the whole
 *  budget: these asks are a few hundred words, so a call still running after
 *  two minutes has stalled rather than being legitimately long — and cutting it
 *  short leaves room for the retry that usually succeeds. A piece that fails
 *  twice falls back to something readable rather than taking the pass down. */
export const CHUNK_BUDGET_MS = 120_000
export const CHUNK_TRIES = 2

/** Words per translation call. The output is a whole English text, about as
 *  long as its input, so this sits with the simplifier rather than with the
 *  glossary — and the whole story in one call is what used to run past the
 *  function's budget on a long part. */
export const TRANSLATE_CHUNK_WORDS = 400

const SUMMARY_SCHEMA = {
  type: 'OBJECT',
  properties: { summary: { type: 'STRING' } },
  required: ['summary'],
}

/** Translate the finished story into English, over the final text. Split out of
 *  the writing call because it doubled that call's output for something
 *  mechanical — and doing it last means extensions cost nothing here.
 *
 *  Long stories are translated in parallel pieces, split on paragraph
 *  boundaries so joining them back reproduces the story's shape exactly. The
 *  summary is its own small call over the whole story: it is the one part that
 *  needs to see all of it, and it is far too short to be worth carrying inside
 *  a piece that might fail. */
async function translateStory(
  deck: Deck,
  story: string,
  kind: StoryKind,
  onMeta?: (m: CallMeta) => void,
  isScript = false,
): Promise<{ translation: string; summary: string }> {
  const native = meaningLanguageOf(deck)
  const langCode = langCodeFor(deck.language)
  const scripted = kind === 'dialogue' || isScript
  const noun =
    kind === 'learn' || kind === 'paste'
      ? 'text'
      : kind === 'dialogue'
        ? 'dialogue'
        : isScript
          ? 'script'
          : 'story'
  const chunks = chunkForRewrite(story, langCode, TRANSLATE_CHUNK_WORDS)

  const promptFor = (chunk: string) =>
    [
      chunks.length > 1
        ? `Translate this EXTRACT from a ${deck.language} ${noun} into natural ${native}. Other extracts are handled separately — translate only the text below, all of it, and nothing else. Return it as one string in "translation".`
        : `Translate this ${deck.language} ${noun} into natural ${native}. Return the whole translation as one string in "translation".`,
      scripted
        ? `Keep every [Scene header] line, every speaker label (Name: / Name：), and blank lines between turns 1-for-1, and translate every line — do not summarise, abridge, merge turns, or add anything.`
        : `Keep the paragraph breaks of the original, keep dialogue inside quotation marks “…”, and translate every line — do not summarise, abridge or add anything.`,
      `Write ${native} a person would actually write: idiomatic, not a word-for-word calque of the ${deck.language}.`,
      `Text:\n${chunk}`,
    ].join('\n')

  // The summary is made here, from the text as it finally stands, rather than
  // in the writing pass: extensions and the vocabulary edit both change the
  // story after it is written, and a summary of the draft can end up
  // describing a scene that was cut.
  const summaryPrompt = [
    `Below is a finished ${noun} in ${deck.language}, for a language learner.`,
    kind === 'learn'
      ? `Return "summary": what this text explains, in ${native}, at most ${SUMMARY_MAX_WORDS} words. It is shown to the learner BEFORE they read, so they can spend their attention on the language rather than on working out what is being said. Plain and concrete — the main idea, and the people, places and dates it goes through. No questions, no commentary on the text.`
      : kind === 'paste'
        ? `Return "summary": what this text is about, in ${native}, at most ${SUMMARY_MAX_WORDS} words. It is shown to the learner BEFORE they read, so they can spend their attention on the language rather than on working out what is happening. Plain and concrete — who, where, what is being said. No questions, no commentary on the text.`
        : kind === 'dialogue'
          ? `Return "summary": the situation and main friction or twist in this dialogue, in ${native}, at most ${SUMMARY_MAX_WORDS} words. It is shown to the learner BEFORE they read, so they know the scene and who is talking. Plain and concrete — who, where, and what complication comes up. No questions, no commentary.`
          : `Return "summary": the plot of this story in ${native}, at most ${SUMMARY_MAX_WORDS} words. It is shown to the learner BEFORE they read, so they can spend their attention on the language rather than on working out what is happening. Plain and concrete — who, where, what happens — naming the characters. No suspense-building, no questions, no commentary on the story.`,
    `Story:\n${story}`,
  ].join('\n')

  const metas: CallMeta[] = []
  const collect = (m: CallMeta) => metas.push(m)

  const [pieces, summary] = await Promise.all([
    Promise.all(
      chunks.map(({ text: chunk }, i) =>
        callGeminiJson<{ translation: string }>(promptFor(chunk), TRANSLATION_SCHEMA, {
          label: chunks.length > 1 ? `translate-${i + 1}/${chunks.length}` : 'translate',
          budgetMs: CHUNK_BUDGET_MS,
          tries: CHUNK_TRIES,
          onMeta: collect,
        })
          .then((r) => (r.translation ?? '').trim())
          // One piece missing costs the reader that stretch of English; the
          // whole pass throwing costs them the story.
          .catch((e) => {
            console.warn(`[story] translate piece ${i + 1} failed`, e)
            return ''
          }),
      ),
    ),
    callGeminiJson<{ summary: string }>(summaryPrompt, SUMMARY_SCHEMA, {
      label: 'summary',
      budgetMs: CHUNK_BUDGET_MS,
      tries: CHUNK_TRIES,
      onMeta: collect,
    })
      .then((r) => r.summary ?? '')
      .catch((e) => {
        console.warn('[story] summary failed — the story opens without one', e)
        return ''
      }),
  ])

  const sum = (pick: (m: CallMeta) => number | undefined) =>
    metas.reduce((n, m) => n + (pick(m) ?? 0), 0)
  onMeta?.({
    model: metas[0]?.model,
    thinking: metas[0]?.thinking,
    // The pieces ran together, so the pass cost the slowest of them, not the sum.
    ms: Math.max(0, ...metas.map((m) => m.ms ?? 0)),
    promptTokens: sum((m) => m.promptTokens),
    outputTokens: sum((m) => m.outputTokens),
    thoughtTokens: sum((m) => m.thoughtTokens),
    passes: chunks.length + 1,
  })

  return {
    // The English is its own text; pieces of one paragraph join back into one.
    translation: pieces
      .map((piece, i) => (piece ? `${i === 0 ? '' : chunks[i].sep}${piece}` : ''))
      .join('')
      .trim(),
    summary: clipWords(summary, SUMMARY_MAX_WORDS),
  }
}

/** Cut a text to its first `max` words. The model is asked for the limit and
 *  usually keeps it; this is for the times it doesn't. */
export function clipWords(text: string, max: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (words.length <= max) return words.join(' ')
  return `${words.slice(0, max).join(' ')}…`
}

/** Roughly how much story one glossary call can cover inside the function's
 *  time budget. The glossary is by far the largest output in the pipeline —
 *  every distinct word of the story paired with a meaning runs to several times
 *  the token count of the story itself — so this is the call that reaches the
 *  60-second limit first, and the only thing that shrinks it is covering less
 *  text per call. Lowered from 300 when entries grew an emoji and a root. */
export const GLOSSARY_CHUNK_WORDS = 250
export const ZH_GLOSSARY_CHUNK_WORDS = 120
export const ZH_GLOSSARY_CHUNK_CHARS = 220

function fitsGlossaryChunk(text: string, langCode: string | null): boolean {
  if (langCode === 'zh') {
    return (
      countWords(text, langCode) <= ZH_GLOSSARY_CHUNK_WORDS &&
      text.replace(/\s+/g, '').length <= ZH_GLOSSARY_CHUNK_CHARS
    )
  }
  return countWords(text, langCode) <= GLOSSARY_CHUNK_WORDS
}

/** Break a story into pieces small enough to gloss in one call each, preferring
 *  paragraph boundaries, falling back to sentence boundaries for a paragraph
 *  oversized on its own, then grouping back up so short paragraphs share a
 *  call. Sense comes from the surrounding sentence, which stays intact either
 *  way, so splitting costs the glossary nothing. */
export function splitForGlossary(text: string, langCode: string | null): string[] {
  const sentJoin = langCode === 'zh' ? '' : ' '
  const pieces: string[] = []
  for (const para of text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)) {
    if (fitsGlossaryChunk(para, langCode)) {
      pieces.push(para)
      continue
    }
    let buf = ''
    for (const raw of splitSentences(para, langCode)) {
      const sentence = raw.trim()
      if (!sentence) continue
      const combined = buf ? `${buf}${sentJoin}${sentence}` : sentence
      if (buf && !fitsGlossaryChunk(combined, langCode)) {
        pieces.push(buf)
        buf = sentence
      } else {
        buf = combined
      }
    }
    if (buf) pieces.push(buf)
  }

  const chunks: string[] = []
  let current = ''
  for (const piece of pieces) {
    const combined = current ? `${current}\n\n${piece}` : piece
    if (current && !fitsGlossaryChunk(combined, langCode)) {
      chunks.push(current)
      current = piece
    } else {
      current = combined
    }
  }
  if (current) chunks.push(current)
  return chunks.length > 0 ? chunks : [text]
}

export function buildGlossaryPrompt(opts: {
  language: string
  /** What the meanings are written in. English when left out. */
  native?: string
  chunk: string
  isExtract: boolean
  characterNames?: string[]
  alreadyGlossed?: string[]
}): string {
  const {
    language,
    native = DEFAULT_MEANING_LANGUAGE,
    chunk,
    isExtract,
    characterNames = [],
    alreadyGlossed = [],
  } = opts
  const langCode = langCodeFor(language)
  return [
    isExtract
      ? `Below is an EXTRACT from a story in ${language}, written for a language learner who reads it by tapping words for their meanings. Build the lookup glossary for this extract. Other extracts are handled separately — cover only the words below.`
      : `Below is a finished story in ${language}, written for a language learner who reads it by tapping words for their meanings. Build the lookup glossary for it.`,
    `Text:\n${chunk}`,
    `List EVERY distinct word that appears in the text above — content words AND function words (pronouns, prepositions, particles, connectives, numbers, everything), including character names. Use the exact surface form used in the text (keep inflected, conjugated and affixed forms as they appear; do not reduce them to dictionary form). Give each a concise ${native} meaning matching the sense it carries in that sentence, not its most common sense in isolation.`,
    langCode === 'zh'
      ? `CHINESE WORD BOUNDARIES — Segment into natural multi-character words and spoken expressions (e.g. 服务员, 不好意思, 小程序, 开小差, 扫码, 取号, 折腾, 基站, 怎么样). NEVER split a multi-character word into individual characters (do NOT list 服 and 务 separately when the text says 服务员). Include a single-character entry ONLY when that character genuinely stands alone as its own word in the sentence (e.g. 我, 的, 了, 啊, 很, 卡).`
      : '',
    `The reader must be able to look up any single word of the text and find it here. Do not skip words that seem obvious, and do not add words that do not appear in the text.`,
    `Set isNew=true for content words (nouns, verbs, adjectives, adverbs), and isNew=false for function words (pronouns, prepositions, particles, connectives, numbers) and personal names${characterNames.length ? ` (${characterNames.join(', ')})` : ''}.`,
    alreadyGlossed.length > 0
      ? `SKIP these words — the reader already has them from earlier parts of this story, and an entry for any of them is wasted: ${alreadyGlossed.join(', ')}. Every OTHER word of the text still needs one.`
      : '',
    langCode === 'en' ? EN_GLOSS_RULE : '',
    ROMAN_RULE(language, 'every glossary entry'),
    MEMORY_RULE(language, native),
    CASUAL_FORM_RULE(language),
    FREQ_RULE(language),
  ]
    .filter(Boolean)
    .join('\n')
}

/** Gloss a finished story: every word of it, in the surface form it appears
 *  in, so a reader can tap anything. Split out of the writing call — annotating
 *  a text that already exists is a different, easier job than predicting the
 *  glossary of a text being written, and it leaves the writing call free to
 *  spend its whole output on prose.
 *
 *  Long stories are glossed in parallel pieces, so the pass costs about as much
 *  wall-clock as its slowest piece rather than the sum of all of them. */
async function glossaryFor(opts: {
  deck: Deck
  story: StoryProse
  bankWords: string[]
  /** Entries this reader already has from earlier parts of the same thread.
   *  Any that this part uses again are reused verbatim instead of being asked
   *  for a second time — by part five, a serial is paying to define "dan" and
   *  "yang" over and over. The saved story still ends up with a complete
   *  glossary; the difference is only in what we ask the model for. */
  known?: GlossaryEntry[]
  onMeta?: (m: CallMeta) => void
}): Promise<GlossaryEntry[]> {
  const { deck, story, bankWords, known = [], onMeta } = opts
  const langCode = langCodeFor(deck.language)
  const chunks = splitForGlossary(story.story, langCode)

  // Only the ones this part actually uses: the rest would be dead weight in
  // the prompt and in the saved record alike.
  const used = new Set(tokenizeWords(story.story, langCode).map((w) => w.toLowerCase()))
  const reused = new Map<string, GlossaryEntry>()
  for (const entry of known) {
    const key = entry.word?.trim().toLowerCase()
    if (key && used.has(key) && !reused.has(key)) reused.set(key, entry)
  }
  const alreadyGlossed = [...reused.values()].map((e) => e.word)

  const metas: CallMeta[] = []
  const lists = await Promise.all(
    chunks.map((chunk, i) =>
      callGeminiJson<{ glossary: GlossaryEntry[] }>(
        buildGlossaryPrompt({
          language: deck.language,
          native: meaningLanguageOf(deck),
          chunk,
          isExtract: chunks.length > 1,
          characterNames: story.characterNames,
          alreadyGlossed,
        }),
        glossarySchemaFor(deck.language),
        {
          label: chunks.length > 1 ? `glossary-${i + 1}/${chunks.length}` : 'glossary',
          budgetMs: CHUNK_BUDGET_MS,
          tries: CHUNK_TRIES,
          onMeta: (m) => metas.push(m),
        },
      )
        .then((p) => p.glossary ?? [])
        .catch((e) => {
          console.warn(`[story] glossary piece ${i + 1}/${chunks.length} failed`, e)
          return [] as GlossaryEntry[]
        }),
    ),
  )

  const sum = (pick: (m: CallMeta) => number | undefined) =>
    metas.reduce((n, m) => n + (pick(m) ?? 0), 0)
  onMeta?.({
    model: metas[0]?.model,
    thinking: metas[0]?.thinking,
    // The pieces ran together, so the pass cost the slowest of them, not the sum.
    ms: Math.max(0, ...metas.map((m) => m.ms ?? 0)),
    promptTokens: sum((m) => m.promptTokens),
    outputTokens: sum((m) => m.outputTokens),
    thoughtTokens: sum((m) => m.thoughtTokens),
    passes: chunks.length,
  })

  // First mention of a word wins: the pieces share one text, so they agree,
  // and the earliest use is the one the reader meets first. Newness is computed
  // locally against the learner's word bank rather than sending the whole bank
  // in every prompt.
  const bankSet = new Set(bankWords.map((w) => defKey(w)).filter(Boolean))
  const merged = new Map<string, GlossaryEntry>(reused)
  for (const list of lists) {
    for (const entry of list) {
      const key = entry.word?.trim().toLowerCase()
      if (key && !merged.has(key)) {
        merged.set(key, {
          ...entry,
          isNew: !!entry.isNew && !bankSet.has(defKey(entry.word)),
        })
      }
    }
  }
  return [...merged.values()]
}

const AUDIT_SCHEMA = {
  type: 'OBJECT',
  properties: { words: { type: 'ARRAY', items: { type: 'STRING' } } },
  required: ['words'],
}

const SIMPLIFY_SCHEMA = {
  type: 'OBJECT',
  properties: { text: { type: 'STRING' } },
  required: ['text'],
}

/** Words per simplification call. Comfortably larger than the glossary's chunk:
 *  the output here is the text itself, where the glossary's is an entry per
 *  distinct word, several times longer than what it covers. */
export const SIMPLIFY_CHUNK_WORDS = 400

/** A chunk that comes back under this share of its original length dropped
 *  something rather than simplifying it, and is thrown away. */
const SIMPLIFY_MIN_KEPT = 0.6

/** A chunk of a story to be rewritten, and the text that separated it from the
 *  one before — a blank line between paragraphs, a space inside one. Carrying
 *  the separator is what lets an oversized paragraph be split without inventing
 *  a paragraph break when the pieces are joined back up. */
export interface Chunk {
  text: string
  /** What goes before this chunk when rejoining. Empty for the first. */
  sep: string
}

/** Split a story into pieces of at most `maxWords` for a pass whose output
 *  REPLACES the text — so `chunks.map(c => c.sep + c.text).join('')` has to
 *  reproduce the original exactly. Paragraph boundaries first; a single
 *  paragraph over the budget is split on sentences and rejoined with a space,
 *  because a model that returns a 999-word story as one paragraph (which
 *  happens) would otherwise put the whole thing through in one call — the very
 *  thing the splitting is here to prevent. */
export function chunkForRewrite(
  text: string,
  langCode: string | null,
  maxWords: number,
): Chunk[] {
  const chunks: Chunk[] = []
  const paras = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
  for (const [i, para] of paras.entries()) {
    const paraSep = i === 0 ? '' : '\n\n'
    if (countWords(para, langCode) <= maxWords) {
      const last = chunks.at(-1)
      // Short paragraphs ride along with the one before, up to the budget.
      if (last && i > 0 && countWords(`${last.text} ${para}`, langCode) <= maxWords) {
        last.text = `${last.text}${paraSep}${para}`
      } else {
        chunks.push({ text: para, sep: paraSep })
      }
      continue
    }
    // Too big on its own: break it on sentence ends, and remember that the
    // pieces are one paragraph so they come back as one.
    let current = ''
    let sep = paraSep
    for (const sentence of para.split(/(?<=[.!?…”"])\s+/)) {
      if (current && countWords(`${current} ${sentence}`, langCode) > maxWords) {
        chunks.push({ text: current, sep })
        sep = ' '
        current = sentence
      } else {
        current = current ? `${current} ${sentence}` : sentence
      }
    }
    if (current) chunks.push({ text: current, sep })
  }
  return chunks.length > 0 ? chunks : [{ text, sep: '' }]
}

/** Group whole paragraphs into chunks of at most `maxWords`.
 *
 *  Unlike `splitForGlossary` this never breaks a paragraph. A single paragraph
 *  over the budget becomes an oversized chunk of its own rather than being
 *  split — which is why passes that replace the text use `chunkForRewrite`
 *  instead, and this one is left to callers that only read it. */
export function groupParagraphs(
  text: string,
  langCode: string | null,
  maxWords: number,
): string[] {
  const paras = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
  const chunks: string[] = []
  let current = ''
  for (const para of paras) {
    if (current && countWords(`${current}\n\n${para}`, langCode) > maxWords) {
      chunks.push(current)
      current = para
    } else {
      current = current ? `${current}\n\n${para}` : para
    }
  }
  if (current) chunks.push(current)
  return chunks.length > 0 ? chunks : [text]
}

/** Distinct words that were in the prose before this pass and are gone after
 *  it — the trace's one-number answer to "did that actually change anything?". */
export function swappedWords(before: string, after: string, langCode: string | null): number {
  const keys = (t: string) => {
    const set = new Set<string>()
    for (const tok of tokenizeWords(t, langCode)) {
      const k = tok.trim().toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
      if (k) set.add(k)
    }
    return set
  }
  const had = keys(before)
  const has = keys(after)
  let n = 0
  for (const k of had) if (!has.has(k)) n++
  return n
}

/** Second pass over the finished prose: replace every word above the band and
 *  change nothing else.
 *
 *  Writing under a vocabulary ceiling and checking one afterwards are different
 *  jobs, and the model is far better at the second. While generating it holds a
 *  plot, a cast, a length, a register and an ending all at once, and vocabulary
 *  is the constraint that quietly loses to the others — asking harder did not
 *  fix that, because the instruction was never what was missing. Editing, the
 *  text already exists: the judgement is one word at a time, local, with
 *  nothing to trade it against. It is the same reason the length loop works by
 *  measuring the draft rather than by asking for length more firmly.
 *
 *  Pieces run in parallel, and any piece that fails or comes back truncated
 *  falls back to its original text — a paragraph that is too hard beats a
 *  paragraph that is missing. */
export async function simplifyStory(opts: {
  deck: Deck
  story: string
  band: VocabBand
  kind: StoryKind
  register: StoryRegister
  format?: StoryFormat
  /** Words the writer was asked to use because the reader is learning them.
   *  They stay, whatever their frequency — swapping one out for an easier
   *  word removes the very thing the story was built to show. */
  keepWords?: string[]
  onMeta?: (m: CallMeta) => void
}): Promise<string> {
  const { deck, story, band, kind, register, format = 'prose', keepWords = [], onMeta } = opts
  const isScript = format === 'script' || kind === 'dialogue'
  const langCode = langCodeFor(deck.language)
  const chunks = chunkForRewrite(story, langCode, SIMPLIFY_CHUNK_WORDS)
  const metas: CallMeta[] = []

  // Ask what is actually wrong before rewriting anything. The answer is a short
  // list of words; a rewrite is the whole story again, in output tokens, and
  // most of the time it comes back changed in no way at all — the run that
  // prompted this reported "0 words swapped out" after sixty seconds of it.
  // One cheap call tells us which chunks are worth rewriting, if any.
  const audit = await callGeminiJson<{ words: string[] }>(
    [
      // Deliberately not `vocabSpec`: that one is written at whoever is
      // WRITING the story ("build the story from…", "before you return…"), and
      // this call writes nothing. Same band, stated as a test to apply.
      `Below is a story in ${deck.language} written for a language learner at ${band.cefr}. This reader knows roughly the ${band.commonWords} most common words of ${deck.language} — ordinary spoken vocabulary, the words a graded reader at that level uses.`,
      `Return "words": every word in the story that falls OUTSIDE that — literary, formal, technical, bookish, written-register, or merely uncommon. For each one ask: would someone a few months into learning ${deck.language} know this word? If not, list it.`,
      `Use the exact form the word takes in the text. Do not list names of people or places.${kind === 'learn' ? ' Do not list a key term the text stops to explain — the reader is meant to learn it.' : ''} Do not list words that are inside the vocabulary — a list padded with ordinary words costs the reader a rewrite they did not need.`,
      langCode === 'id'
        ? `Also list any of these, which are always too formal here whatever their frequency: beliau, tersebut, sehingga, namun, oleh karena itu, adapun, dengan demikian, seraya, sembari — and any word where a commoner synonym exists (mendadak→tiba-tiba, sunyi→sepi, menatap→melihat, gerbang→pintu, ransel→tas).`
        : langCode === 'en'
          ? `Also list any of these, which are always too bookish here whatever their frequency: whilst, thus, hence, moreover, nevertheless, upon, amidst — and any word where a commoner synonym exists (gaze→look, commence→start, purchase→buy, require→need). Do not list a contraction, or a part of a common phrasal verb.`
          : '',
      // The audit is hunting for words above the band, and to a model that
      // knows written Indonesian best, nggak and udah look like errors.
      keepWords.length > 0
        ? `Never list any of these words, or any form of them — the reader is learning them and they are in the story on purpose: ${keepWords.join(', ')}.`
        : '',
      isCasual(register)
        ? `The story is written in casual spoken ${deck.language} on purpose${!isScript && register === 'friend' ? ', narration included — someone is telling it out loud' : ''}. Never list a casual spoken form (${langCode === 'id' ? 'nggak, udah, aja, gimana, kok, sih, lho, dong, deh, ngomong, bilangin, pesen, nyampe, mampir, nongkrong, nitip, kabarin, seriusan, patungan and the like' : langCode === 'en' ? "contractions, gonna, wanna, gotta, dunno, kinda, phrasal verbs, anyway, no worries and the like" : 'contractions, particles, spoken verb forms'}) — they are what the reader is here to learn.`
        : '',
      `If every word is inside the vocabulary, return an empty list. That is a normal answer, not a failure.`,
      `Story:\n${story}`,
    ]
      .filter(Boolean)
      .join('\n'),
    AUDIT_SCHEMA,
    { label: 'audit', budgetMs: CHUNK_BUDGET_MS, tries: CHUNK_TRIES, onMeta: (m) => metas.push(m) },
  ).catch((e) => {
    // Without the audit we don't know which chunks are clean, so rewrite them
    // all — the old behaviour, and still correct, just dearer.
    console.warn('[story] vocabulary audit failed — simplifying every chunk', e)
    return { words: [] as string[], failed: true }
  })
  const auditFailed = 'failed' in audit
  const offenders = new Set(
    (audit.words ?? []).map((w) => w.trim().toLowerCase()).filter(Boolean),
  )
  // A chunk with nothing above the band is already what the rewrite would
  // return. Left alone it costs nothing and cannot come back damaged.
  const offendersIn = (chunk: string): string[] => [
    ...new Set(tokenizeWords(chunk, langCode).filter((w) => offenders.has(w.toLowerCase()))),
  ]
  const needsWork = (chunk: string) => auditFailed || offendersIn(chunk).length > 0
  if (!auditFailed && offenders.size === 0) {
    onMeta?.({ ...metas[0], passes: 1 })
    return story
  }

  const promptFor = (chunk: string) =>
    [
      chunks.length > 1
        ? `Below is an EXTRACT from a story in ${deck.language} written for a language learner. Some of its words are above the reader's level. Rewrite the extract so every word is inside the vocabulary below, and change nothing else. Other extracts are handled separately — edit only the text below.`
        : `Below is a story in ${deck.language} written for a language learner. Some of its words are above the reader's level. Rewrite it so every word is inside the vocabulary below, and change nothing else.`,
      vocabSpec(deck.language, band),
      `HOW TO EDIT — this is a vocabulary edit, not a rewrite:`,
      `• Keep the events, the people, the order and the meaning exactly as they are. Add nothing, cut nothing, and improve nothing.`,
      isScript
        ? `• Keep every [Scene header] line, every speaker label (Name: / Name：), and every blank line between turns exactly intact. Never convert script lines into narrative prose or wrap dialogue in quotation marks.`
        : `• Keep every paragraph break, and keep all dialogue inside “…”.`,
      `• Keep every name of a person or place spelled exactly as it is.`,
      `• Keep the length. Replacing one hard word with three easy ones is right; dropping the sentence is not.`,
      `• Keep every detail. Where a hard word names something specific, say the same specific thing in a few easy words rather than swapping in a plainer detail.`,
      `• Where a sentence is already simple enough, leave it alone word for word.`,
      keepWords.length > 0
        ? `• Leave these words, and every form of them, exactly as they are — the reader is learning them: ${keepWords.join(', ')}.`
        : '',
      isCasual(register)
        ? `• The text is in casual spoken ${deck.language} on purpose. Keep every casual form as it is — never "correct" one to its standard written form — and keep any replacement word casual too.`
        : '',
      // An easy word can be a wrong one: "annexed" swapped for "took" is a
      // different claim. A story survives that; an explanation doesn't.
      kind === 'learn'
        ? `• This text explains real facts. Every claim, number and date must mean exactly the same after the edit — where a plain word would change what is claimed, use a few plain words that say exactly it. Keep any key term the text stops to explain.`
        : '',
      // The audit already found them, and a rewrite told what to fix is both
      // more accurate and less tempted to rewrite what is fine.
      offendersIn(chunk).length > 0
        ? `THE WORDS TO REPLACE, found in this extract: ${offendersIn(chunk).join(', ')}. Replace each of them; leave the rest of the text as it is.`
        : '',
      `Return the complete edited text in "text": the whole extract, not a summary, and not only the parts you changed.`,
      `Text:\n${chunk}`,
    ]
      .filter(Boolean)
      .join('\n')

  const edited = await Promise.all(
    chunks.map(({ text: chunk }, i) =>
      !needsWork(chunk)
        ? Promise.resolve(chunk)
        : callGeminiJson<{ text: string }>(promptFor(chunk), SIMPLIFY_SCHEMA, {
            label: chunks.length > 1 ? `simplify-${i + 1}/${chunks.length}` : 'simplify',
            budgetMs: CHUNK_BUDGET_MS,
            tries: CHUNK_TRIES,
            onMeta: (m) => metas.push(m),
          })
            .then((r) => {
              const text = (r.text ?? '').trim()
              if (countWords(text, langCode) < countWords(chunk, langCode) * SIMPLIFY_MIN_KEPT) {
                console.warn(`[story] simplify piece ${i + 1} came back short — keeping the original`)
                return chunk
              }
              return text
            })
            .catch((e) => {
              console.warn(`[story] simplify piece ${i + 1} failed — keeping the original`, e)
              return chunk
            }),
    ),
  )

  const sum = (pick: (m: CallMeta) => number | undefined) =>
    metas.reduce((n, m) => n + (pick(m) ?? 0), 0)
  onMeta?.({
    model: metas[0]?.model,
    thinking: metas[0]?.thinking,
    ms: Math.max(0, ...metas.map((m) => m.ms ?? 0)),
    promptTokens: sum((m) => m.promptTokens),
    outputTokens: sum((m) => m.outputTokens),
    thoughtTokens: sum((m) => m.thoughtTokens),
    // The audit plus however many chunks actually had something to fix.
    passes: 1 + chunks.filter((c) => needsWork(c.text)).length,
  })

  return edited.map((piece, i) => `${chunks[i].sep}${piece}`).join('')
}

/** Indonesian as people actually talk it. "Casual spoken Indonesian" alone
 *  came back as tidak, sudah and saja: textbook Indonesian with "aku" in it.
 *  The forms have to be named, or the model writes the language it was asked
 *  for in the register it reads most of. */
const ID_CASUAL_STORY = [
  `In dialogue, use the forms people actually say, never the written ones: nggak (not tidak), udah (not sudah), aja (not saja), gimana, gitu, gini, emang, bener, deket, tau, liat, abis, kalo, sampe, pake, belom, ntar, cuma, kayak, banget.`,
  `Use the particles that carry the tone of real speech where a speaker would: kok, sih, dong, deh, lho, kan, ya, nih, tuh, waduh. A few per scene, not one on every line.`,
  `Spoken verb forms are right in dialogue: ngomong, nunggu, nyari, ngerti, mikir, nanya, nonton — and -in in place of -kan or -i (bilangin, tungguin, beliin).`,
  `People address each other the Indonesian way, by age and role: Kak, Mas, Mbak, Pak, Bu, Dek.`,
  `Pronouns: aku and kamu between people who know each other; saya to a stranger or someone older. gue and lo only between young friends in Jakarta.`,
  `Narration between the dialogue stays plain and relaxed — simple spoken Indonesian, never bookish. The casual forms belong to the people talking.`,
]

/** Everyday spoken Indonesian toolkit for script mode — rich in practical
 *  daily-life verbs, reactions, and basa-basi a learner immediately uses. */
const ID_EVERYDAY_SCRIPT_RULES = [
  `Use the everyday forms Indonesians actually say, never textbook equivalents: nggak (not tidak), udah (not sudah), aja (not saja), gimana, gitu, gini, emang, bener, deket, tau, liat, abis, kalo, sampe, pake, belom, ntar, cuma, kayak, banget.`,
  `Use natural spoken particles and quick reactions where a speaker would: kok, sih, dong, deh, lho, kan, ya, nih, tuh, waduh, eh, lah, wah, nah, ya udah, bentar deh, seriusan?, masa sih?, kirain…, emang iya?.`,
  `Use high-frequency everyday spoken verbs and daily-life shortcuts: ngomong, nunggu, nyari, ngerti, mikir, nanya, nonton, nyampe, mampir, nongkrong, jajan, pesen, nitip, nebeng, ngaret, batalin, cobain, ambilin, kirimin, kabarin, bayarin, talangin, patungan — and -in in place of -kan or -i (bilangin, tungguin, beliin).`,
  `Include natural Indonesian basa-basi and everyday politeness: permisi, duluan ya, makasih banyak ya, nggak usah repot-repot, maaf ya telat, udah makan belom?, mau ke mana?, plus age/role address terms (Kak, Mas, Mbak, Pak, Bu, Dek).`,
  `Pronouns: aku and kamu between people who know each other; saya to a stranger or someone older; gue and lo only between young friends in Jakarta.`,
]

/** Indonesian words a story should never be handed to "use", even though
 *  they are among the commonest: the written register every story is told
 *  to avoid, and — in a casual or friend-told story — the standard forms of
 *  the words people actually say (saya for aku, tidak for nggak, lihat for
 *  liat). Handing the writer "saya" asks it to break its own speech rules;
 *  the common-words list surfaced exactly that in the prompt preview. */
const ID_WRITTEN_ONLY = [
  'beliau', 'tersebut', 'sehingga', 'namun', 'adapun', 'seraya', 'sembari', 'oleh', 'demikian',
  'ialah', 'merupakan', 'apabila',
]
const ID_STANDARD_NOT_SPOKEN = [
  'saya', 'anda', 'tidak', 'sudah', 'saja', 'lihat', 'melihat', 'begitu', 'begini', 'bagaimana',
  'memang', 'benar', 'tahu', 'kalau', 'sampai', 'pakai', 'belum', 'nanti', 'seperti', 'hanya',
  'mengapa', 'kenapa', 'bicara', 'berbicara', 'mengerti', 'menunggu', 'mencari', 'bertanya',
  'menonton', 'berpikir', 'dekat', 'habis', 'sedang', 'bahwa', 'agar', 'kepada', 'telah',
  'jika', 'bila', 'adalah', 'ingin', 'pada', 'tak', 'sangat', 'akan',
]

/** Whether a common word is wrong to hand the writer for this story — see
 *  `ID_WRITTEN_ONLY`. Only Indonesian has such a list so far. */
export function unsuitableForStory(
  word: string,
  language: string,
  register: StoryRegister,
): boolean {
  if (langCodeFor(language) !== 'id') return false
  const w = word.toLowerCase()
  if (ID_WRITTEN_ONLY.includes(w)) return true
  return isCasual(register) && ID_STANDARD_NOT_SPOKEN.includes(w)
}

/** What a casual thread asks for on top of the level. A story is told largely
 *  through talk, because talk is what the reader wants to be able to follow;
 *  an explainer has no one talking, so its own voice relaxes instead. */
function casualSpec(
  language: string,
  kind: StoryKind,
  register: StoryRegister,
  format: StoryFormat = 'prose',
): string {
  const code = langCodeFor(language)
  const id = code === 'id'
  const zh = code === 'zh'
  const en = code === 'en'
  const isScript = format === 'script'
  if (kind !== 'learn' && !isScript && register === 'friend') return friendSpec(language)
  if (kind === 'learn')
    return id
      ? `CASUAL SPEECH — write it the way someone would explain it out loud to a friend, not the way a textbook writes it: nggak, udah, aja, gimana, emang, kayak, banget, and the odd kok, sih or lho. Relaxed, not slangy.`
      : zh
        ? `CASUAL SPEECH — write it the way someone would explain it out loud to a friend.\n${ZH_SPOKEN_RULES.join('\n')}`
        : en
          ? `CASUAL SPEECH — write it the way someone would explain it out loud to a friend. Relaxed, not slangy.\n${EN_SPOKEN_RULES.join('\n')}`
          : `CASUAL SPEECH — write it the way someone would explain it out loud to a friend: the contractions and spoken forms native speakers really use, not textbook ${language}. Relaxed, not slangy.`
  if (isScript) {
    const lines = id
      ? ID_EVERYDAY_SCRIPT_RULES
      : zh
        ? ZH_SPOKEN_RULES
        : en
          ? EN_SPOKEN_RULES
          : [
            `Every spoken line sounds the way native speakers actually talk day to day — natural contractions, dropped words, fillers, particles, and everyday small talk, never textbook phrasing.`,
          ]
    return [
      `CASUAL SPOKEN SCRIPT — this reader is learning everyday spoken ${language} for real-life conversations.`,
      ...lines.map((l) => `• ${l}`),
    ].join('\n')
  }
  const lines = id
    ? ID_CASUAL_STORY
    : zh
      ? ZH_SPOKEN_RULES
      : en
        ? [
            ...EN_SPOKEN_RULES,
            `Narration between the dialogue stays plain and relaxed. The casual forms belong to the people talking.`,
          ]
        : [
          `In dialogue, people speak ${language} the way native speakers really talk day to day — the contractions, dropped words, fillers and particles of real speech, not textbook forms.`,
          `Narration between the dialogue stays plain and relaxed. The casual forms belong to the people talking.`,
        ]
  return [
    `CASUAL SPEECH — this reader wants to understand people the way they really talk.`,
    `• Tell a good half of the story through people talking to each other: ordinary exchanges as well as the important ones.`,
    ...lines.map((l) => `• ${l}`),
  ].join('\n')
}

/** A story told out loud by someone who was there. Casual threads kept their
 *  narration plain, which left half of every story in a register nobody
 *  speaks; here the telling itself is speech, so every sentence is the
 *  language the reader wants to follow — the way a friend tells you what
 *  happened to them, asides and all. */
function friendSpec(language: string): string {
  const code = langCodeFor(language)
  const id = code === 'id'
  const lines = id
    ? [
        ...ID_CASUAL_STORY.slice(0, -1),
        `The telling uses the same spoken forms as the dialogue — nggak, udah, aja, banget, kayak, gitu, soalnya, makanya, pas, tadi, tuh — and the turns of someone telling a story: "Jadi gini…", "Terus…", "Eh, ternyata…", "Ya udah…", "Tau nggak…". Where a speaker would reach for one, not on every line.`,
      ]
    : code === 'en'
      ? [
          ...EN_SPOKEN_RULES,
          `The telling uses the turns of someone telling a story: "So, the other day…", "Anyway…", "And guess what?", "It turns out…". Where a speaker would reach for one, not on every line.`,
        ]
      : [
        `Both the telling and the dialogue are ${language} the way native speakers really talk day to day — the contractions, dropped words, fillers and particles of real speech, not textbook forms.`,
      ]
  return [
    `TOLD BY A FRIEND — this reader wants to understand people the way they really talk, so the whole story is told OUT LOUD by one of the people in it, in the first person, the way you tell a friend over coffee what happened to you. There is no neutral narrator: every sentence, not only the dialogue, is casual spoken ${language}.`,
    `• The one telling it speaks to the listener now and then — a question, an aside, what they thought of someone — and only knows what they saw, heard or guessed.`,
    `• It is still a story with scenes: things happen in order, and people talk to each other in “…”, in ordinary exchanges as well as the important ones. Never a summary of events.`,
    `• The one telling it has a name, and someone says it early on. In a later part of a serial, the same person goes on telling it.`,
    ...lines.map((l) => `• ${l}`),
  ].join('\n')
}

/** The language-level line shared by the writing and extension prompts. It
 *  constrains the LANGUAGE and says outright that the story is not to be
 *  simplified with it: left to itself, a model asked for a story "for a
 *  language learner" writes a children's story. */
export function levelSpec(
  language: string,
  band: VocabBand,
  kind: StoryKind = 'story',
  register: StoryRegister = 'standard',
  format: StoryFormat = 'prose',
): string {
  const casual = langCodeFor(language) === 'id' && register === 'standard' ? ` ("aku", not "saya")` : ''
  const language_ = `It is for an adult reading ${language} at ${band.cefr}. Keep the LANGUAGE at that level: roughly the ${band.commonWords} most common words, short sentences, casual spoken ${language}${casual}`
  const level =
    kind === 'learn'
      ? `${language_}, as a friend who knows the subject would explain it over dinner. Don't simplify the THINKING — plain words, adult ideas.`
      : format === 'script'
        ? `${language_}. Don't simplify the STORY — write natural spoken dialogue an adult would want to finish.`
        : `${language_}, dialogue in “…”. Don't simplify the STORY — write something an adult would want to finish.`
  return isCasual(register) ? `${level}\n${casualSpec(language, kind, register, format)}` : level
}

/** How a Learn part ends: on the question the next part of the plan answers,
 *  or — past the last one — by showing how the parts fit. The explainer's
 *  version of the serial cadence: a reason to open the next part that is a
 *  real question, not a cliffhanger. */
function learnEndingSpec(next: string | undefined): string {
  return next
    ? `End on the question the next part answers (${next}) — a question the reader now wants answered, not an announcement of what comes next.`
    : `End by showing, in a sentence or two, how this part fits with what came before. No moral, no list.`
}

const OUTLINE_SCHEMA = {
  type: 'OBJECT',
  properties: { parts: { type: 'ARRAY', items: { type: 'STRING' } } },
  required: ['parts'],
}

/** Plan a Learn series before its first part is written. */
async function planCourse(opts: {
  deck: Deck
  topic: string
  lengthWords: number
  onMeta?: (m: CallMeta) => void
}): Promise<string[]> {
  const { deck, topic, lengthWords, onMeta } = opts
  const native = meaningLanguageOf(deck)
  const prompt = [
    `An adult learning ${deck.language} wants to understand this topic by reading about it in ${deck.language}: "${topic}". Plan a short series of readings, about ${lengthWords} words each.`,
    `Return "parts": between 4 and 8 items, in ${native}, one per reading. Each is a short title of two to five words, a colon, then one sentence: the one idea that reading explains, and the real person, place, moment or object it is told through.`,
    `Start where someone who knows nothing about it would start, and order the parts so each needs only the ones before it. Choose the parts that make the topic make sense, not every fact about it: causes and consequences over lists of names and dates.`,
    `Only well-established history and ideas. Where experts genuinely disagree, a part can be about that disagreement.`,
  ].join('\n')
  const out = await callGeminiJson<{ parts: string[] }>(prompt, OUTLINE_SCHEMA, {
    tier: 'story',
    effort: 'medium',
    label: 'plan',
    budgetMs: CHUNK_BUDGET_MS,
    onMeta,
  })
  return (out.parts ?? []).map((p) => p.trim()).filter(Boolean).slice(0, 8)
}

/** Grow a story that came back short: hand the draft back and ask for the
 *  missing stretch, then splice it on. */
export async function extendStory(opts: {
  deck: Deck
  story: StoryDraft
  missingWords: number
  band: VocabBand
  kind: StoryKind
  /** A story's continuation becomes its new ending, so it has to land the
   *  same way: the ending line of the brief the draft was written to. Unused
   *  for Learn, whose top-up goes in before the ending it already has. */
  ending: string
  /** What the reader asked of this part, so the top-up keeps to it. */
  steer?: string
  register: StoryRegister
  format?: StoryFormat
  onMeta?: (m: CallMeta) => void
}): Promise<StoryDraft> {
  const {
    deck,
    story,
    missingWords,
    band,
    kind,
    ending,
    steer,
    register,
    format = 'prose',
    onMeta,
  } = opts
  const isScript = format === 'script'
  const noun = kind === 'learn' ? 'text' : isScript ? 'script' : 'story'
  const prompt = [
    `Below is a ${noun} in ${deck.language}. It stopped too early and needs about ${missingWords} more words.`,
    `${kind === 'learn' ? 'Text' : isScript ? 'Script' : 'Story'} so far, titled "${story.title}":\n${story.story}`,
    kind === 'learn'
      ? `Its last paragraph hands over to the next part, so write a passage to go just BEFORE that last paragraph. Go further into this part's idea — a concrete example, a cause, a consequence — and leave what the last paragraph asks for the next part to answer. Only well-established facts; leave a detail out rather than guess it. Do not repeat or recap anything above.`
      : isScript
        ? `Write ONLY the continuation in the EXACT same script format: each spoken turn on its own paragraph as "Name: spoken line" (optional "[Short scene header]" only if the location genuinely changes), separated by blank lines. NO narrative paragraphs, NO descriptions, NO stage directions or parentheticals like "(ketawa)", NO quotation marks. Keep the conversation flowing naturally with snappy back-and-forth, everyday banter, and small talk with the same people acting on what they know. Do not repeat or recap anything above.`
        : `Write ONLY the continuation, following on from the last line in the same voice, with the same people (no new named characters). Move the story forward with what happens next, at the same pace and the same scale: let the situation already there play out or deepen, with everyone acting on what they know. No new twist, secret or crime — and not description or small talk either. Do not repeat or recap anything above.`,
    steer ? `The reader asked this part for: "${steer}". Keep to it.` : '',
    levelSpec(deck.language, band, kind, register, format),
    kind === 'learn' ? '' : ending,
    `Separate paragraphs with a blank line. Return the ${kind === 'learn' ? 'passage' : 'continuation'} alone, in ${deck.language}, in "story".`,
  ]
    .filter(Boolean)
    .join('\n')

  const more = await callGeminiJson<{ story: string }>(prompt, EXTEND_SCHEMA, {
    // A story's top-up only has to read well; an explainer's has to be true,
    // and the one that ran without thinking credited Borobudur's dynasty with
    // a rival's temple. Learn pays for the writer's model and a moment's thought.
    ...(kind === 'learn' ? { tier: 'story' as const, effort: 'medium' as const } : {}),
    label: 'extend',
    // A top-up is optional: the reader is waiting on a story they could already
    // read, and a length that falls short costs them less than the wait.
    budgetMs: 150_000,
    onMeta,
  })
  const added = (more.story ?? '').trim()
  // A story's top-up continues it and becomes its ending. A Learn part
  // already ends on the question its next part answers — the first top-up
  // that ran after it answered that question, and part one ate part two — so
  // the new passage goes in before the last paragraph instead.
  if (kind === 'learn') return { ...story, story: insertBeforeLastParagraph(story.story, added) }
  return { ...story, story: `${story.story.trimEnd()}\n\n${added}` }
}

/** Put `added` in as its own paragraph(s) just before the text's last one —
 *  or after it, when there is only the one. */
export function insertBeforeLastParagraph(text: string, added: string): string {
  const paras = text.trim().split(/\n\s*\n/)
  const extra = added.trim()
  if (!extra) return text.trim()
  if (paras.length < 2) return `${paras.join('')}\n\n${extra}`
  const last = paras.pop()!
  return [...paras, extra, last].join('\n\n')
}

const EMPTY_BIBLE: StoryBible = { logline: '', cast: [], places: [], facts: [], openThreads: [] }

/** The Learn version of the world record: not who wants what, but what the
 *  series has explained — so the next part builds on it instead of starting
 *  again. Same shape as a story's, so the reader's "Previously…" and "Who's
 *  who" work unchanged: the cast is the real people met so far. */
function learnBiblePrompt(deck: Deck, text: string, previous?: StoryBible): string {
  const native = meaningLanguageOf(deck)
  return [
    previous
      ? `Below is the latest part of a series in ${deck.language} that explains a real topic. Update the record of what the series has covered, so the next part builds on it without repeating it.`
      : `Below is the first part of a series in ${deck.language} that explains a real topic. Record what it covered, so the next part can build on it without repeating it.`,
    previous
      ? `The record before this part — carry forward what still matters, add what this part explained:\n${JSON.stringify(previous)}`
      : '',
    `Return "characterNames": every personal name used in the text, spelled exactly as in the text.`,
    `And "bible": "logline" — ONE ${native} sentence saying what this part explained, shown to the reader as "Previously…" before the next part; "cast" — the real people named who matter to the topic, each with their role and what they were after ("secret" always empty); "places" — the places; "facts" — at most 8 key points the series has established, the ones a later part builds on; "terms" — the key terms the series has explained, each as "${deck.language} term (${native})"; "openThreads" — the questions the text raised and left for later, or empty.`,
    NATIVE_RULE(native, 'every value in "bible" except names and the terms themselves'),
    `Text:\n${text}`,
  ]
    .filter(Boolean)
    .join('\n')
}

/** Read what a Learn series part covered off the finished text so the next
 *  part builds on it instead of repeating it. */
async function extractLearnBible(opts: {
  deck: Deck
  text: string
  previous?: StoryBible
  onMeta?: (m: CallMeta) => void
}): Promise<{ characterNames: string[]; bible: StoryBible }> {
  const { deck, text, previous, onMeta } = opts
  const out = await callGeminiJson<{
    characterNames: string[]
    bible: StoryBible
  }>(learnBiblePrompt(deck, text, previous), BIBLE_SCHEMA, {
    label: 'bible',
    budgetMs: CHUNK_BUDGET_MS,
    tries: CHUNK_TRIES,
    onMeta,
  })
  return {
    characterNames: out.characterNames ?? [],
    bible: out.bible ?? EMPTY_BIBLE,
  }
}

/** Whether a failed call is the kind another attempt might survive: the model
 *  ran out of time, the tier is overloaded, or the server gave up. A missing
 *  key, an expired session or a rejected prompt is none of those, and retrying
 *  only makes the reader wait longer for the same message. Used for the
 *  chunked passes' retries. */
export function worthRetrying(e: unknown): boolean {
  if (!(e instanceof ApiError)) return true // a network blip: worth one more go
  return e.status === 429 || e.status >= 500
}

/** Gemini refused the content — the server's 422. Retrying the same prompt
 *  gets the same answer; only a different prompt can get past it. */
export function isRefusal(e: unknown): boolean {
  return e instanceof ApiError && e.status === 422
}

/** How much of the previous part a refused continuation is retried with. */
const RETRY_TAIL_PARAGRAPHS = 3

/** A continuation's source cut down for a second try after Gemini refused the
 *  first. Google's unswitchable block gives no reason and usually trips on the
 *  previous part's text, so the retry keeps only its closing paragraphs — enough
 *  to pick up from — and drops the cast's secrets, the other place a dark turn
 *  is spelled out. */
export function trimForRetry<T extends { story: string; bible?: StoryBible }>(from: T): T {
  const paragraphs = from.story.split(/\n\s*\n/).filter((p) => p.trim())
  const tail = paragraphs.slice(-RETRY_TAIL_PARAGRAPHS).join('\n\n')
  const story = paragraphs.length > RETRY_TAIL_PARAGRAPHS ? `[…]\n\n${tail}` : tail
  const bible = from.bible && {
    ...from.bible,
    cast: from.bible.cast.map(({ secret: _secret, ...c }) => c),
  }
  return { ...from, story, ...(bible ? { bible } : {}) }
}

/** How close to the requested length is close enough to stop topping up. */
export const LENGTH_TOLERANCE = 0.9
/** Cap on top-up passes — each one is another round-trip. */
export const MAX_EXTENSIONS = 2

/** Most words from the reader's bank handed to the writer. A handful it can
 *  actually use; hundreds only pull every story toward the same topics. */
const MAX_WANTED_WORDS = 20
/** How many of those slots go to common words the reader has never met. */
const MAX_COMMON_WORDS = 6

/** A running trace of one generation: the passes, in order, with what each
 *  produced and what it cost. Shared by the two halves of a generation, so the
 *  annotation passes appear in the same list as the writing ones.
 *
 *  Made by `createTrace` rather than declared inside the generator because the
 *  story is now handed to the reader before the last passes finish — the two
 *  halves are separate calls, and this is what still joins them. */
export interface Trace {
  steps: StoryStep[]
  step: <T>(
    key: string,
    label: string,
    run: (onMeta: (m: CallMeta) => void) => Promise<T>,
    detail?: (result: T) => string,
  ) => Promise<T>
}

export function createTrace(onProgress?: (steps: StoryStep[]) => void): Trace {
  const steps: StoryStep[] = []
  const emit = () => onProgress?.(steps.map((s) => ({ ...s })))


  /** Run one pass inside the trace: time it, record what it produced, and log
   *  it. A pass that throws is recorded before the error propagates, so a
   *  failed generation still says which pass died and how long it took. */
  async function step<T>(
    key: string,
    label: string,
    run: (onMeta: (m: CallMeta) => void) => Promise<T>,
    detail?: (result: T) => string,
  ): Promise<T> {
    const s: StoryStep = { key, label, startedAt: Date.now() }
    steps.push(s)
    emit()
    try {
      const result = await run((m) => {
        s.meta = m
      })
      s.ms = Date.now() - s.startedAt
      s.ok = true
      s.detail = detail?.(result)
      emit()
      console.log(`[story] ${key} ${(s.ms / 1000).toFixed(1)}s`, {
        detail: s.detail,
        ...s.meta,
      })
      return result
    } catch (e) {
      s.ms = Date.now() - s.startedAt
      s.ok = false
      s.error = e instanceof Error ? e.message : String(e)
      emit()
      console.error(`[story] ${key} failed after ${(s.ms / 1000).toFixed(1)}s`, s.error)
      throw e
    }
  }

  return { steps, step }
}

export interface LearnDraftOpts {
  deck: Deck
  /** The words being learned. The writer sees a sample of these, not all. */
  learningWords: string[]
  /** How hard the vocabulary may be (see `VOCAB_BANDS`). */
  vocabLevel: VocabLevel
  topic?: string
  lengthWords: number
  continueFrom?: {
    title: string
    story: string
    direction?: string
    bible?: StoryBible
    topic?: string
  }
  register?: StoryRegister
  outline?: string[]
  partIndex?: number
  focusWords?: string[]
  recurWords?: string[]
  commonWords?: string[]
  onDraft?: (draft: StoryDraft) => void | Promise<void>
  onProgress?: (steps: StoryStep[]) => void
}

/** Everything the Learn writing call is told, and the word roll that went into it. */
export interface LearnBrief {
  prompt: string
  retryPrompt?: string
  endingLine: string
  wanted: string[]
  needsPlan: boolean
}

/** Build a Learn part's prompt without sending it. */
export function buildLearnBrief(opts: LearnDraftOpts): LearnBrief {
  const { deck, learningWords, vocabLevel, lengthWords, continueFrom } = opts
  const { focusWords = [], recurWords = [] } = opts
  const commonWords = (opts.commonWords ?? []).slice(0, MAX_COMMON_WORDS)
  const { register = 'standard', partIndex = 0 } = opts
  const topic = opts.topic?.trim()
  const band = bandFor(vocabLevel)

  const shuffled = [...learningWords].sort(() => Math.random() - 0.5)
  const wanted = [...new Set([...focusWords, ...commonWords, ...recurWords, ...shuffled])].slice(
    0,
    MAX_WANTED_WORDS,
  )
  const steer = continueFrom?.direction?.trim()
  const threadTopic = continueFrom?.topic?.trim()
  const outline = opts.outline
  const needsPlan = !continueFrom && !outline && !!topic

  const briefFrom = (from: typeof continueFrom) =>
    learnBrief({
      language: deck.language,
      native: meaningLanguageOf(deck),
      band,
      lengthWords,
      topic: threadTopic || topic || '',
      outline,
      partIndex,
      previous: from,
      bible: from?.bible,
      steer,
      wanted,
      register,
    })
  const brief = briefFrom(continueFrom)
  return {
    prompt: brief.prompt,
    retryPrompt: continueFrom && briefFrom(trimForRetry(continueFrom)).prompt,
    endingLine: brief.ending,
    wanted,
    needsPlan,
  }
}

export async function writeLearnDraft(opts: LearnDraftOpts, trace?: Trace): Promise<StoryProse> {
  const { deck, lengthWords, continueFrom } = opts
  const { register = 'standard' } = opts
  const topic = opts.topic?.trim()
  const bible = continueFrom?.bible
  const langCode = langCodeFor(deck.language)
  const band = bandFor(opts.vocabLevel)
  const steer = continueFrom?.direction?.trim()
  const { step } = trace ?? createTrace(opts.onProgress)

  const planned =
    !continueFrom && !opts.outline && topic
      ? await step(
          'plan',
          'Planning the series',
          (onMeta) => planCourse({ deck, topic, lengthWords, onMeta }),
          (parts) => `${parts.length} parts`,
        ).catch((): string[] => {
          console.warn('[story] plan failed — writing the first part without one')
          return []
        })
      : undefined
  const outline = opts.outline ?? (planned && planned.length > 0 ? planned : undefined)

  const brief = buildLearnBrief({ ...opts, outline })
  const { wanted } = brief

  const write = (key: string, label: string, prompt: string) =>
    step(
      key,
      label,
      (onMeta) =>
        callGeminiJson<StoryDraft>(prompt, STORY_SCHEMA, {
          tier: 'story',
          effort: 'medium',
          label: key,
          onMeta,
        }),
      (p) => `${countWords(p.story, langCode)} of ${lengthWords} words`,
    )
  let draft = await write('write', 'Writing', brief.prompt).catch((e) => {
    if (!brief.retryPrompt || !isRefusal(e)) throw e
    console.warn('[story] write refused — retrying with only the end of the previous part')
    return write('write-short', 'Writing again from a shorter recap', brief.retryPrompt)
  })
  await opts.onDraft?.(draft)

  for (let pass = 0; pass < MAX_EXTENSIONS; pass++) {
    const have = countWords(draft.story, langCode)
    if (have >= lengthWords * LENGTH_TOLERANCE) break
    try {
      draft = await step(
        `extend-${pass + 1}`,
        `Making it longer (${have} of ${lengthWords} words)`,
        (onMeta) =>
          extendStory({
            deck,
            story: draft,
            missingWords: Math.max(40, lengthWords - have),
            band,
            kind: 'learn',
            ending: brief.endingLine,
            steer,
            register,
            onMeta,
          }),
        (p) => `${countWords(p.story, langCode)} of ${lengthWords} words`,
      )
    } catch {
      break
    }
  }

  const written = draft.story
  const [story, world] = await Promise.all([
    step(
      'simplify',
      'Making the words easier',
      (onMeta) =>
        simplifyStory({ deck, story: written, band, kind: 'learn', register, keepWords: wanted, onMeta }),
      (after) => `${swappedWords(written, after, langCode)} words swapped out`,
    ).catch(() => {
      console.warn('[story] simplify failed — the text stands as written')
      return written
    }),
    step(
      'bible',
      'Noting who and what',
      (onMeta) => extractLearnBible({ deck, text: written, previous: bible, onMeta }),
      (w) => `${w.characterNames.length} names, ${w.bible.openThreads.length} open threads`,
    ).catch(() => {
      console.warn('[story] bible failed — carrying the previous one forward')
      const kept = bible ?? EMPTY_BIBLE
      return { characterNames: kept.cast.map((c) => c.name), bible: kept }
    }),
  ])

  const prose: StoryProse = { title: draft.title, story, ...world }
  return planned && planned.length > 0 ? { ...prose, outline: planned } : prose
}

export type DialogueLevel = 'everyday' | 'colloquial' | 'native'

export const DIALOGUE_LEVELS: {
  id: DialogueLevel
  label: string
  zhLabel: string
  hint: string
}[] = [
  {
    id: 'everyday',
    label: 'Everyday',
    zhLabel: 'Everyday',
    hint: 'Clear spoken dialogue (~2,000 common words) plus essential topic terms.',
  },
  {
    id: 'colloquial',
    label: 'Real spoken',
    zhLabel: 'Real 口语',
    hint: 'Natural everyday spoken phrasing, particles, and pushback — no textbook stiffness.',
  },
  {
    id: 'native',
    label: 'Native',
    zhLabel: 'Unfiltered native',
    hint: 'Full-speed local phrasing, idioms people actually say, and subtle nuance.',
  },
]

export interface DialogueDraftOpts {
  deck: Deck
  topic: string
  lengthWords: number
  level: DialogueLevel
  targetWords?: string[]
  onDraft?: (draft: StoryDraft) => Promise<void> | void
  onProgress?: (steps: StoryStep[]) => void
}

const DIALOGUE_STORY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    story: { type: 'STRING' },
    characterNames: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['title', 'story', 'characterNames'],
}

export function buildDialogueBrief(opts: {
  language: string
  topic: string
  lengthWords: number
  level: DialogueLevel
  targetWords?: string[]
}): string {
  const { language, topic, lengthWords, level, targetWords = [] } = opts
  const langCode = langCodeFor(language)
  const isZh = langCode === 'zh'
  const cleanTargets = targetWords.map((w) => w.trim()).filter(Boolean)

  const levelGuidance =
    level === 'everyday'
      ? `LANGUAGE LEVEL — Everyday (~2,000 common words). Keep sentence structure clear and accessible, while still using the real domain terms this situation requires. Avoid stiff textbook phrasing.`
      : level === 'colloquial'
        ? `LANGUAGE LEVEL — Real spoken. Write the way locals actually talk out loud in this situation: natural fillers, discourse markers, modal particles, polite pushback, and spoken shorthand — never stiff textbook dialogue.`
        : `LANGUAGE LEVEL — Unfiltered native. Write at full natural local speed with authentic idioms, subtle tone shifts, quick counter-questions, and everyday slang/colloquialisms real people use.`

  const speakerRule = isZh
    ? `FORMAT — Write ONLY spoken dialogue (no narrator prose, no stage directions, no bracketed actions). Put each speaker turn in its own paragraph separated by a blank line, starting with a concise speaker label and full-width colon, e.g. "前台：…" or "我：…". Aim for roughly 16–26 alternating turns totaling about ${lengthWords} words.`
    : `FORMAT — Write ONLY spoken dialogue (no narrator prose, no stage directions, no bracketed actions). Put each speaker turn in its own paragraph separated by a blank line, starting with a concise speaker label and colon, e.g. "Receptionist: …" or "Me: …". Aim for roughly 16–26 alternating turns totaling about ${lengthWords} words.`

  return [
    `Write a realistic, practical spoken dialogue in ${language} between 2 (or at most 3) speakers for this real-life situation: "${topic.trim()}".`,
    speakerRule,
    `REALISTIC FRICTION & TWISTS — Do NOT write a sterile, overly smooth textbook Q&A. Include realistic everyday friction that happens in real life: e.g. a persistent upsell or package pitch, rapid-fire clarifying questions, a minor hiccup/misunderstanding or paperwork snag, polite pushback or negotiation, and a practical resolution.`,
    levelGuidance,
    ...(isZh ? ZH_SPOKEN_RULES : []),
    ...(langCode === 'en' ? EN_SPOKEN_RULES : []),
    cleanTargets.length > 0
      ? `TARGET VOCABULARY — Weave as many of these words/expressions as fit naturally across the conversation (spread them out; never force an awkward line): ${cleanTargets.join(', ')}.`
      : '',
    `Return:`,
    `- "title": a short, natural title in ${language}.`,
    `- "story": the full dialogue text formatted as specified above.`,
    `- "characterNames": ONLY actual personal names used in the text (e.g. ${isZh ? '小王, 李医生' : langCode === 'en' ? 'Emma, Mr Collins' : 'Budi, Sari'}). NEVER include pronouns or generic role labels (such as ${isZh ? '我, 前台, 医生, 销售, 顾客' : 'Me, Receptionist, Doctor, Customer'}), because role labels are real vocabulary the learner should be able to tap.`,
  ]
    .filter(Boolean)
    .join('\n')
}

export async function writeDialogueDraft(
  opts: DialogueDraftOpts,
  trace?: Trace,
): Promise<StoryProse> {
  const { deck, topic, lengthWords, level, targetWords } = opts
  const langCode = langCodeFor(deck.language)
  const { step } = trace ?? createTrace(opts.onProgress)

  const prompt = buildDialogueBrief({
    language: deck.language,
    topic,
    lengthWords,
    level,
    targetWords,
  })

  const res = await step(
    'dialogue',
    'Writing the dialogue',
    (onMeta) =>
      callGeminiJson<{ title: string; story: string; characterNames: string[] }>(
        prompt,
        DIALOGUE_STORY_SCHEMA,
        {
          tier: 'story',
          label: 'dialogue',
          budgetMs: CHUNK_BUDGET_MS,
          tries: 2,
          onMeta,
        },
      ),
    (p) => `${countWords(p.story, langCode)} words`,
  )

  await opts.onDraft?.({ title: res.title, story: res.story })

  const characterNames = (res.characterNames ?? [])
    .map((n) => n.trim())
    .filter(Boolean)

  return {
    title: res.title,
    story: res.story,
    characterNames,
    bible: EMPTY_BIBLE,
  }
}

/** The Learn brief: what the writing call is told when the thread explains a
 *  real topic instead of inventing one. The story brief's craft asks are about
 *  people who want things; these are about an idea landing — one at a time,
 *  through something concrete, with its causes — and about not being wrong,
 *  which a story cannot be and an explanation can. */
function learnBrief(o: {
  language: string
  native: string
  band: VocabBand
  lengthWords: number
  topic: string
  outline?: string[]
  partIndex: number
  previous?: { title: string; story: string }
  bible?: StoryBible
  steer?: string
  wanted: string[]
  register: StoryRegister
}): { prompt: string; ending: string } {
  const { language, native, band, lengthWords, topic, outline, partIndex, previous, bible, steer, wanted, register } = o
  const beyondPlan = outline !== undefined && partIndex >= outline.length
  const ending = learnEndingSpec(outline?.[partIndex + 1])
  const prompt = [
    `Write part ${partIndex + 1}${outline && !beyondPlan ? ` of ${outline.length}` : ''} of a short series in ${language} that explains a real topic to an adult: "${topic}". About ${lengthWords} words.`,
    outline
      ? `The series plan, in ${native}:\n${outline.map((p, i) => `${i + 1}. ${p}${i === partIndex ? '   ← THIS PART' : ''}`).join('\n')}`
      : '',
    beyondPlan
      ? `The plan is finished. This part goes one step further: the most interesting thing about the topic the series has not covered yet.`
      : '',
    previous ? `Previous part, titled "${previous.title}":\n${previous.story}` : '',
    bible
      ? [
          `Already covered — build on it, don't explain it again:`,
          bible.facts.length > 0 ? `Key points: ${bible.facts.join('; ')}` : '',
          (bible.terms?.length ?? 0) > 0 ? `Terms already explained: ${bible.terms!.join(', ')}` : '',
          bible.cast.length > 0
            ? `People already introduced: ${bible.cast.map((c) => `${c.name} (${c.role})`).join('; ')}`
            : '',
        ]
          .filter(Boolean)
          .join('\n')
      : '',
    steer
      ? `The reader asked for this part to cover: "${steer}". It must, early — this outranks the plan.`
      : '',
    levelSpec(language, band, 'learn', register),
    [
      `What makes it worth reading:`,
      `- one idea, explained properly, rather than a list of facts`,
      `- told through something concrete — a real person, a place, a moment, an object, a number — and then a step back to say what it shows`,
      `- the why behind every what: the causes, and what people at the time wanted and feared`,
      `- at most three key terms the reader needs for this topic; when one first appears, explain it in plain words in the same sentence`,
      `- at least one thing the reader would not have guessed, that is true`,
    ].join('\n'),
    `Only state what is well established. Never invent a quote, a name, a number or a date — leave a detail out rather than guess it. Where experts disagree, say so in a sentence. An imagined scene is fine only if the text says it is imagined ("Imagine…").`,
    ending,
    `Separate paragraphs with a blank line.`,
    wanted.length > 0 ? `Use some of these words where they fit naturally: ${wanted.join(', ')}` : '',
    `Return a short title and the text, both in ${language}.`,
  ]
    .filter(Boolean)
    .join('\n')
  return { prompt, ending }
}

/** The passes that explain a finished story: its English, its summary and its
 *  glossary. Separated from the writing because the reader does not have to
 *  wait for them — the story is saved and readable the moment the prose is
 *  done, and these fill in behind it. Nothing here can fail in a way that
 *  costs the reader the story, because by the time it runs the story is
 *  already on disk. */
export async function annotateStory(
  opts: {
    deck: Deck
    prose: StoryProse
    /** The reader's own words, for deciding what counts as new. */
    bankWords: string[]
    /** Glossary entries from earlier parts of this thread (see `glossaryFor`). */
    knownGlossary?: GlossaryEntry[]
    kind?: StoryKind
    isScript?: boolean
    onProgress?: (steps: StoryStep[]) => void
  },
  trace?: Trace,
): Promise<{ translation: string; summary: string; glossary: GlossaryEntry[] }> {
  const { deck, prose, bankWords, knownGlossary, kind = 'story', isScript = false } = opts
  const { step } = trace ?? createTrace(opts.onProgress)

  // Translate and gloss last, over the text as it finally stands — so
  // extensions cost nothing extra here and no word of the story goes unglossed.
  // They read the same finished text and neither needs the other's output, so
  // they run together: the pair costs the slower of them instead of the sum.
  //
  // Both are best-effort, and for the same reason. They explain a story that
  // already exists, and a part that is written, extended and simplified is not
  // thrown away because the pass that was meant to annotate it didn't come
  // back — the reader can still tap any word, because `defineWords` fills in
  // whatever the glossary is missing, on demand, as they read.
  const [translated, glossary] = await Promise.all([
    step(
      'translate',
      'Translating',
      (onMeta) => translateStory(deck, prose.story, kind, onMeta, isScript),
      (t) => `${countWords(t.translation, 'en')} words`,
    ).catch(() => {
      console.warn('[story] translation failed — the story stands untranslated')
      return { translation: '', summary: '' }
    }),
    step(
      'glossary',
      'Looking up the words',
      (onMeta) =>
        glossaryFor({ deck, story: prose, bankWords, known: knownGlossary, onMeta }),
      (g) => `${g.length} entries`,
    ).catch((): GlossaryEntry[] => {
      console.warn('[story] glossary failed — the story stands, words resolve on tap instead')
      return []
    }),
  ])
  const { translation, summary } = translated
  return { translation, summary, glossary }
}

/** Both halves, in order — one Learn part, fully annotated, in one await. */
export async function generateLearnPart(
  opts: LearnDraftOpts & {
    /** The reader's known words, for deciding what the glossary marks as new. */
    knownWords: string[]
    knownGlossary?: GlossaryEntry[]
  },
): Promise<Story> {
  const trace = createTrace(opts.onProgress)
  const prose = await writeLearnDraft(opts, trace)
  const { translation, summary, glossary } = await annotateStory(
    {
      deck: opts.deck,
      prose,
      bankWords: [...opts.knownWords, ...opts.learningWords],
      knownGlossary: opts.knownGlossary,
      kind: 'learn',
    },
    trace,
  )
  const { steps } = trace
  const total = Math.max(...steps.map((s) => s.startedAt + (s.ms ?? 0))) - steps[0].startedAt
  console.log(`[story] done in ${(total / 1000).toFixed(1)}s`, steps)
  return { ...prose, translation, glossary, summary }
}

const MNEMONIC_SCHEMA = {
  type: 'OBJECT',
  properties: { keyword: { type: 'STRING' }, mnemonic: { type: 'STRING' } },
  required: ['keyword', 'mnemonic'],
}

export interface Mnemonic {
  /** The English sound-alike the image hangs on — "pin to" for pintu. */
  keyword: string
  /** One sentence tying the sound-alike to the meaning. */
  mnemonic: string
}

/** A keyword-method mnemonic for one stubborn word.
 *
 *  The keyword method (Atkinson, 1975) is among the best-evidenced techniques
 *  for vocabulary: find a first-language word that SOUNDS like the foreign
 *  one, then a vivid image in which that sound-alike does the foreign word's
 *  meaning. "pintu" → "pin to" → pin a note TO the door. The sound carries
 *  the reader to the keyword, the image carries the keyword to the meaning.
 *
 *  Asked for on demand, for words the reader keeps needing to look up — a
 *  mnemonic on a word that is sticking by itself is clutter. */
export async function generateMnemonic(opts: {
  deck: Deck
  word: string
  meaning: string
  roman?: string
}): Promise<Mnemonic> {
  const { deck, word, meaning, roman } = opts
  const native = meaningLanguageOf(deck)
  const prompt = [
    `Make a keyword-method mnemonic for ${withArticle(native)} speaker learning ${deck.language} who keeps forgetting the word "${word}"${roman ? ` (pronounced roughly "${roman}")` : ''}, meaning "${meaning}".`,
    `Step 1 — "keyword": ${withArticle(native)} word or short phrase that SOUNDS like "${word}" (or like its first syllables) when said aloud. Sound is everything here: pick by ear, not by spelling, and prefer something concrete that can be pictured.`,
    `Step 2 — "mnemonic": ONE short sentence (at most 20 words) in which the keyword's image does the thing the word means, so vividly it is hard to forget — absurd, physical, specific. Write the sound-alike part in CAPITALS so the reader can hear it. Example for pintu / door: "PIN a note TO the door and slam it."`,
    NATIVE_RULE(native, 'both fields'),
    `Rules: the sentence must contain the meaning plainly (the reader should get from the picture to "${meaning}" without guessing). Do not explain the technique, do not add options, do not mention ${deck.language}. Return only the two fields.`,
  ]
    .filter(Boolean)
    .join('\n')
  const m = await callGeminiJson<Mnemonic>(prompt, MNEMONIC_SCHEMA, { label: 'mnemonic' })
  return { keyword: (m.keyword ?? '').trim(), mnemonic: (m.mnemonic ?? '').trim() }
}

const FAMILY_GROUPS = ['doing', 'done', 'accidental', 'state', 'thing', 'person', 'mutual', 'casual', 'other']

const FAMILY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    rootMeaning: { type: 'STRING' },
    forms: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          word: { type: 'STRING' },
          meaning: { type: 'STRING' },
          group: { type: 'STRING', enum: FAMILY_GROUPS },
          affix: { type: 'STRING' },
          example: { type: 'STRING' },
          exampleTranslation: { type: 'STRING' },
        },
        required: ['word', 'meaning', 'group', 'affix'],
      },
    },
  },
  required: ['rootMeaning', 'forms'],
}

/** Every common word built on one root, for the reader to explore.
 *
 *  "Common" is the whole instruction that matters: a model asked for a word
 *  family will happily fill every affix slot, including forms nobody says. A
 *  family the reader can trust is shorter than one that is complete. */
export async function generateFamily(opts: {
  deck: Deck
  root: string
  meaning?: string
}): Promise<{ rootMeaning: string; forms: FamilyForm[] }> {
  const { deck, root, meaning } = opts
  const native = meaningLanguageOf(deck)
  const code = langCodeFor(deck.language)
  const id = code === 'id'
  const zh = code === 'zh'
  const en = code === 'en'
  const prompt = zh
    ? [
        `List the most useful everyday spoken Chinese (口语) compounds and natural chunks built with the character(s) of "${root}"${meaning ? ` (${meaning})` : ''}.`,
        `Only forms in common, everyday spoken use — words or short phrases a local actually says day to day. Leave out literary, archaic, or rare words. Do not include "${root}" itself. Usually 4 to 10 items.`,
        `For each: "word" — the Chinese compound or spoken phrase; "meaning" — a concise ${native} meaning; "group" — doing (verb/action), state (adjective/feeling/state), thing (noun/object/concept), person (role/person), casual (colloquial 口语 expression/chunk), or other; "affix" — a concise character breakdown under 8 words (e.g. "靠(rely) + 谱(standard) = reliable"); "example" — one short, natural spoken Mandarin sentence using it; "exampleTranslation" — its ${native}.`,
        `Return "rootMeaning": the concise ${native} meaning of "${root}".`,
      ].join('\n')
    : [
        `List the word family of the ${deck.language} root "${root}"${meaning ? ` (${meaning})` : ''} for a learner: the words built on it with prefixes, suffixes or both.`,
        `Only forms in common, everyday use — words a native speaker would actually say or write. Leave out rare, archaic or merely possible forms. Do not include the root itself. Usually 4 to 12 forms; fewer is fine.`,
        id
          ? `Include the common casual spoken forms too (e.g. megang for memegang, kepegang for terpegang), in group "casual".`
          : en
            ? `Include the common phrasal verbs built on it too (e.g. give up, give back for give), with "affix" saying what the small word adds. Leave out plain inflections (-s, -ed, -ing).`
            : `Include common casual spoken forms too, in group "casual".`,
        `For each: "meaning" — a concise ${native} meaning; "group" — doing (active verb), done (passive), accidental (happened without intent / able to), state (being in a state, reflexive or intransitive), thing (a noun for a thing, place, result or tool), person (a noun for a person who does it), mutual (doing it to each other or together), casual, or other; "affix" — what the affixes do, in under 8 plain ${native} words, starting with the affix (${en ? `e.g. "-er: the person who does it"` : `e.g. "me-: you do it to something"`}); "example" — one short, natural everyday sentence using it; "exampleTranslation" — its ${native}.`,
        `Return "rootMeaning": the root's own concise ${native} meaning.`,
      ].join('\n')
  const out = await callGeminiJson<{ rootMeaning: string; forms: FamilyForm[] }>(prompt, FAMILY_SCHEMA, {
    label: 'family',
  })
  const seen = new Set<string>([root.toLowerCase()])
  const forms = (out.forms ?? [])
    .map((f) => ({ ...f, word: (f.word ?? '').trim(), meaning: (f.meaning ?? '').trim() }))
    .filter((f) => f.word && f.meaning && !seen.has(f.word.toLowerCase()) && seen.add(f.word.toLowerCase()))
    .map((f) => ({ ...f, group: (FAMILY_GROUPS.includes(f.group) ? f.group : 'other') as FamilyGroup }))
  return { rootMeaning: (out.rootMeaning ?? '').trim(), forms }
}

const DEFINE_PROPS = {
  meaning: { type: 'STRING' },
  isContentWord: { type: 'BOOLEAN' },
  roman: { type: 'STRING' },
  emoji: { type: 'STRING' },
  root: { type: 'STRING' },
  rootMeaning: { type: 'STRING' },
  band: { type: 'INTEGER' },
}

const DEFINE_REQUIRED = ['meaning', 'isContentWord']

export function defineSchemaFor(language: string) {
  return {
    type: 'OBJECT',
    properties: DEFINE_PROPS,
    required: requiresRoman(language) ? [...DEFINE_REQUIRED, 'roman'] : DEFINE_REQUIRED,
  }
}

/** Define a single word on demand — fallback for story words the glossary missed. */
export async function defineWord(opts: {
  deck: Deck
  word: string
  /** Sentence the word was tapped in, to pin down the sense used. */
  sentence?: string
}): Promise<WordDefinition> {
  const { deck, word, sentence } = opts
  const native = meaningLanguageOf(deck)
  const prompt = [
    `Give a concise ${native} meaning for the ${deck.language} word "${word}", as a glossary entry for a language learner.`,
    sentence?.trim() ? `It appears in this sentence — define the sense used here: "${sentence.trim()}"` : '',
    `Also report whether it is a content word (noun, verb, adjective or adverb) rather than a function word.`,
    langCodeFor(deck.language) === 'en' ? EN_GLOSS_RULE : '',
    ROMAN_RULE(deck.language, 'the word'),
    MEMORY_RULE(deck.language, native),
    CASUAL_FORM_RULE(deck.language),
    FREQ_RULE(deck.language),
  ]
    .filter(Boolean)
    .join('\n')
  return callGeminiJson<WordDefinition>(prompt, defineSchemaFor(deck.language))
}

const DEFINE_MANY_ITEM_PROPS = {
  word: { type: 'STRING' },
  ...DEFINE_PROPS,
}

const DEFINE_MANY_REQUIRED = ['word', 'meaning', 'isContentWord']

export function defineManySchemaFor(language: string) {
  return {
    type: 'OBJECT',
    properties: {
      items: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: DEFINE_MANY_ITEM_PROPS,
          required: requiresRoman(language)
            ? [...DEFINE_MANY_REQUIRED, 'roman']
            : DEFINE_MANY_REQUIRED,
        },
      },
    },
    required: ['items'],
  }
}

/** Keep a band only if it is one of ours. */
export function bandOf(n: unknown): number | undefined {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 5 ? n : undefined
}

export interface WordDefinition {
  meaning: string
  isContentWord: boolean
  roman?: string
  emoji?: string
  root?: string
  rootMeaning?: string
  band?: number
}

/** Define a batch of words at once, each in the sentence it was used in — the
 *  same job as `defineWord`, done ahead of time for every word a story's
 *  glossary missed, so nothing is left needing the network mid-read.
 *  Returns a lowercase word → definition map. */
export async function defineWords(opts: {
  deck: Deck
  words: { word: string; sentence?: string }[]
}): Promise<Map<string, WordDefinition>> {
  const { deck, words } = opts
  const native = meaningLanguageOf(deck)
  const prompt = [
    `Below are ${deck.language} words a learner tapped while reading. Give each a concise ${native} meaning, as a glossary entry.`,
    `Each word is listed with the sentence it appears in — define the sense it carries THERE, not its most common sense in isolation. Keep the word in the exact surface form given; do not reduce it to its dictionary form.`,
    `Also report, for each, whether it is a content word (noun, verb, adjective or adverb) rather than a function word. Personal names are not content words.`,
    `Return every word exactly as given, each with its meaning.`,
    langCodeFor(deck.language) === 'en' ? EN_GLOSS_RULE : '',
    ROMAN_RULE(deck.language, 'every entry'),
    MEMORY_RULE(deck.language, native),
    CASUAL_FORM_RULE(deck.language),
    FREQ_RULE(deck.language),
    `Words:`,
    ...words.map((w) => (w.sentence ? `${w.word} — in: "${w.sentence.trim()}"` : w.word)),
  ]
    .filter(Boolean)
    .join('\n')

  const parsed = await callGeminiJson<{
    items: ({ word: string } & WordDefinition)[]
  }>(prompt, defineManySchemaFor(deck.language), {
    label: 'define-words',
    budgetMs: CHUNK_BUDGET_MS,
    tries: CHUNK_TRIES,
  })
  const map = new Map<string, WordDefinition>()
  for (const item of parsed.items ?? []) {
    if (item.word && item.meaning)
      map.set(item.word.trim().toLowerCase(), {
        meaning: item.meaning.trim(),
        isContentWord: !!item.isContentWord,
        roman: item.roman?.trim() || undefined,
        emoji: item.emoji?.trim() || undefined,
        root: item.root?.trim() || undefined,
        rootMeaning: item.rootMeaning?.trim() || undefined,
        band: bandOf(item.band),
      })
  }
  return map
}

// ─── Translate: English → target-language dialogue ──────────────────────────

/** Grammar ceilings for Indonesian, written as three cumulative levels. The
 *  vocabulary is already pinned to the learner's word bank, so this is the only
 *  difficulty dial left — and left to itself a model writes literary prose no
 *  beginner can produce, so every level is spelled out rather than implied. */
const ID_LEVELS: string[][] = [
  [
    `Verbs in BASE FORM only — makan, minum, pergi, beli, lihat, tahu, bawa, kasih. No me-, ber-, di-, ter- prefixes and no -kan, -i or -an suffixes anywhere.`,
    `One clause per turn. Subject–verb–object, and the subject is always stated (never dropped).`,
    `No copula before an adjective: "Saya lapar", never "Saya adalah lapar".`,
    `Possessor follows the noun — "nama saya", "rumah kamu". No -ku / -mu / -nya clitics.`,
    `Negation: "tidak" before verbs and adjectives, "bukan" ONLY before a noun. "Harga itu tidak murah" — never "bukan murah". Use "bukan" only where a noun negation arises naturally; do not force one in to show it off.`,
    `Questions keep the question word in place — "Kamu mau apa?", "Dia di mana?", "Berapa harganya?" — and never use "apakah".`,
    `Time is carried by adverbs only, never by the verb: sudah, belum, akan, sedang, tadi, nanti, besok, kemarin.`,
    `Allowed modals: mau, bisa, harus, boleh. Allowed existential: ada.`,
    `4–10 words per turn.`,
  ],
  [
    `Verbs may take ber- and me- prefixes (bekerja, berangkat, membaca, membeli). Still no di- passive and no -kan / -i suffixes.`,
    `The clitics -ku, -mu and -nya are allowed for possession.`,
    `Simple "yang" relative clauses are allowed, at most one per turn.`,
    `Also allowed: masih, pernah, lagi, juga, saja, sekali.`,
    `At most one subordinate clause per turn, introduced by kalau, karena or waktu.`,
    `4–14 words per turn.`,
  ],
  [
    `The di- passive is allowed and encouraged where a native speaker would use it — Indonesian reaches for it far more often than English does.`,
    `The -kan and -i suffixes and the ke-…-an circumfix are allowed.`,
    `Conversational particles are allowed: -lah, kok, sih, dong, deh, ya, nih.`,
    `Colloquial contractions are allowed: nggak, udah, gimana, gitu, aja, banget, kayak.`,
    `4–18 words per turn.`,
  ],
]

const ID_ALWAYS_BANNED = [
  `Never use reduplication to mark a plural (buku-buku, anak-anak) — Indonesian does not need it and it confuses beginners.`,
  `Never use written-register connectives: sehingga, namun, oleh karena itu, adapun, dengan demikian.`,
  `No idioms, proverbs or figurative language. Every line must mean the sum of its words.`,
  `No Jakarta slang pronouns (gue, gua, lo, loe) and no regional dialect.`,
]

/** The grammar block for a dialogue: the cumulative Indonesian levels where we
 *  have them, a plain graded fallback everywhere else. */
function grammarSpec(language: string, level: 1 | 2 | 3): string {
  if (langCodeFor(language) === 'id') {
    const rules = ID_LEVELS.slice(0, level).flat()
    return [
      `GRAMMAR — level ${level} of 3. These are hard limits, not preferences. A line that breaks one is wrong even if it is beautiful ${language}.`,
      ...rules.map((r) => `• ${r}`),
      ...ID_ALWAYS_BANNED.map((r) => `• ${r}`),
    ].join('\n')
  }
  const generic = langCodeFor(language) === 'en' ? EN_LEVELS : [
    [
      `One clause per sentence — no relative clauses, no subordination.`,
      `Present tense only. Subject always explicit. Subject–verb–object order.`,
      `4–10 words per turn.`,
    ],
    [`Past and future tenses are allowed. At most one subordinate clause per turn.`, `4–14 words per turn.`],
    [`Any everyday spoken construction is allowed, including conditionals and passives.`, `4–18 words per turn.`],
  ]
  return [
    `GRAMMAR — level ${level} of 3. These are hard limits, not preferences.`,
    ...generic.slice(0, level).flat().map((r) => `• ${r}`),
    `• No idioms, proverbs or figurative language. Every line must mean the sum of its words.`,
    `• Concrete over abstract: people doing things in places, not feelings about them.`,
  ].join('\n')
}

/** Register instruction. Standard spoken is the teachable middle — it is what
 *  most decks are built from — and level 3 is where the colloquial forms open
 *  up as a deliberate choice rather than as noise. */
function registerSpec(language: string, level: 1 | 2 | 3): string {
  if (langCodeFor(language) !== 'id') {
    return `REGISTER — casual, everyday spoken ${language}, the way people actually talk. Not formal, literary or textbook language.`
  }
  return [
    `REGISTER — standard spoken Indonesian. Use "saya" for I and "kamu" for you; "Anda" only if the scene is genuinely formal (an official, a stranger at a counter).`,
    level === 3
      ? `At this level colloquial forms (nggak, udah, aja) may appear, but keep them consistent within a speaker.`
      : `Write "tidak", "sudah" and "tidak ada" in full — no nggak, udah or gak at this level.`,
  ].join(' ')
}

export interface Dialogue {
  title: string
  scene: string
  turns: { speaker: string; english: string; target: string }[]
}

const DIALOGUE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    scene: { type: 'STRING' },
    turns: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          speaker: { type: 'STRING' },
          english: { type: 'STRING' },
          target: { type: 'STRING' },
        },
        required: ['speaker', 'english', 'target'],
      },
    },
  },
  required: ['title', 'scene', 'turns'],
}

/** Write the dialogue. Composed in the target language first and glossed into
 *  English second — the other order produces English-shaped sentences that only
 *  translate back word for word. */
export async function writeDialogue(opts: {
  deck: Deck
  knownWords: string[]
  level: 1 | 2 | 3
  turns: number
  /** How many distinct bank words the dialogue must actually use. */
  coverage: number
  topic?: string
  /** Titles of recent dialogues, so a new one doesn't replay the same scene. */
  avoidThemes?: string[]
}): Promise<Dialogue> {
  const { deck, knownWords, level, turns, coverage, topic, avoidThemes = [] } = opts
  const native = meaningLanguageOf(deck)
  const lang = deck.language
  const prompt = [
    `Write a short two-person dialogue in ${lang} for a language learner. The learner will be shown the ${native.toUpperCase()} of each line and must produce the ${lang} themselves, so the ${lang} has to be something a beginner could plausibly write.`,
    `Exactly ${turns} turns, alternating between two speakers. Give both speakers personal names that are natural and common for a native ${lang} speaker, and use the same two names throughout.`,
    topic?.trim()
      ? `Situation: "${topic.trim()}".`
      : `Invent an ordinary, concrete everyday situation with something small at stake — a disagreement, a request, a plan being made, a misunderstanding being cleared up. Not a bare greeting exchange, and not two people simply describing what they see.`,
    avoidThemes.length > 0
      ? `The learner's recent dialogues were: ${avoidThemes.join('; ')}. Pick a clearly different situation.`
      : '',
    `SCENE — return "scene": ONE short ${native} line giving the place and who is talking (e.g. "At a food stall — Budi is ordering lunch from Sari"). It is shown to the learner untranslated. Without it, individual lines have too many valid renderings.`,
    grammarSpec(lang, level),
    registerSpec(lang, level),
    `VOCABULARY — the point of the whole exercise, and the constraint most easily broken. EVERY content word (noun, verb, adjective, adverb) must come from the learner's word bank below. If a line cannot be said with the bank, change what the character says — never reach outside it for a better word.`,
    knownWords.length > 0 ? `Word bank: ${knownWords.join(', ')}` : '',
    `The ONLY words allowed from outside the bank are function words: pronouns, prepositions, articles, question words, numbers, demonstratives, greetings, and common connectives. Every other word in the dialogue must appear in the bank above.`,
    `Before returning, re-read every line and replace any content word that is not in the bank.`,
    `COVERAGE — the dialogue must use at least ${coverage} DIFFERENT words from that bank. Spread them out; don't cram them into one turn.`,
    `${native.toUpperCase()} — return "english" for every turn: natural, idiomatic ${native} of what the speaker says, the kind a person would actually write. Do not word-for-word calque the ${lang}, and do not include the ${lang} in it.`,
    `DISAMBIGUATION — where ${native} genuinely underdetermines the ${lang}, append a short square-bracket note to the ${native} word, and nowhere else. Use exactly this style: "you [one person, casual]", "you [polite]", "you [all of you]", "we [you and me]", "we [not you]". Add a note only when the choice is truly undecidable from the ${native}; never annotate anything else.`,
    `Return "title": a short ${native} title for the scene.`,
    isEnglish(native)
      ? ''
      : `The field name "english" is fixed: fill it with ${native}, and write the square-bracket notes in ${native} too. Only "target" is in ${lang}.`,
  ]
    .filter(Boolean)
    .join('\n')

  const dialogue = await callGeminiJson<Dialogue>(prompt, DIALOGUE_SCHEMA)
  return { ...dialogue, turns: (dialogue.turns ?? []).filter((t) => t.english && t.target) }
}

const ALIGN_SCHEMA = {
  type: 'OBJECT',
  properties: {
    turns: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          index: { type: 'NUMBER' },
          hints: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                en: { type: 'STRING' },
                target: { type: 'STRING' },
                root: { type: 'STRING' },
              },
              required: ['en', 'target', 'root'],
            },
          },
        },
        required: ['index', 'hints'],
      },
    },
  },
  required: ['turns'],
}

/** How a line's prompt side is labelled for the aligner and the grader. */
function lineTag(native: string): string {
  return isEnglish(native) ? 'EN' : native.toUpperCase()
}

/** Align each English line to the target line word by word, so tapping an
 *  English word can reveal the target word behind it. Split from the writing
 *  call for the same reason the story glossary is: annotating a finished text
 *  is an easier job than predicting it while composing. */
export async function alignDialogue(opts: {
  deck: Deck
  dialogue: Dialogue
}): Promise<{ index: number; hints: { en: string; target: string; root: string }[] }[]> {
  const { deck, dialogue } = opts
  const native = meaningLanguageOf(deck)
  const lang = deck.language
  const lines = dialogue.turns
    .map((t, i) => `${i}. ${lineTag(native)}: ${t.english}\n   ${lang.toUpperCase()}: ${t.target}`)
    .join('\n')
  const prompt = [
    `Below are pairs of lines: ${withArticle(native)} sentence and its ${lang} rendering. Align them word by word, so a learner stuck on ${withArticle(native)} word can be shown the ${lang} word that carries it.`,
    lines,
    `For each turn, return its "index" and a "hints" array. Each hint is: "en" — the ${native} word or short phrase, copied EXACTLY as it appears in that ${native} line, including its capitalisation; "target" — the ${lang} word or words that render it, copied exactly from the ${lang} line; "root" — the dictionary form "target" is built on.`,
    langCodeFor(lang) === 'id'
      ? `ROOT — strip every Indonesian affix to reach the base word a dictionary would list: membeli → beli, mengambil → ambil, berangkat → angkat, kedinginan → dingin, rumahnya → rumah, dimakan → makan. A word with no affix is its own root.`
      : `ROOT — the dictionary/citation form of the target word. A word already in that form is its own root.`,
    `Cover every content word (noun, verb, adjective, adverb) and every pronoun in the ${native} line. Skip ${native} function words that have no counterpart in the ${lang}${isEnglish(native) ? ` ("the", "a", "do" in questions, "is" before an adjective)` : ''}.`,
    `"en" must be a run of consecutive words that really occurs in that ${native} line — never invent or reorder. If a square-bracket note follows a word ("we [you and me]"), the "en" is the word alone, without the bracket.`,
    `Where several ${native} words map to one ${lang} word, or one ${native} word to several, make that a single hint pairing the whole spans.`,
  ].join('\n')

  const parsed = await callGeminiJson<{
    turns: { index: number; hints: { en: string; target: string; root: string }[] }[]
  }>(prompt, ALIGN_SCHEMA)
  return parsed.turns ?? []
}

const GRADE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    lines: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          index: { type: 'NUMBER' },
          verdict: { type: 'STRING', enum: ['right', 'close', 'missed'] },
          note: { type: 'STRING' },
          corrected: { type: 'STRING' },
        },
        required: ['index', 'verdict', 'note'],
      },
    },
    overall: { type: 'STRING' },
    pattern: { type: 'STRING' },
  },
  required: ['lines', 'overall'],
}

/** Indonesian's free variation. Without this list a grader marks perfectly good
 *  spoken Indonesian wrong, which is the fastest way to make the whole feature
 *  untrustworthy — and the paired list of real errors is where the useful
 *  feedback actually comes from. */
function acceptanceSpec(language: string): string {
  if (langCodeFor(language) === 'en') return EN_ACCEPTANCE
  if (langCodeFor(language) !== 'id') {
    return `Accept any register or phrasing a native speaker would use for the same meaning. Only mark an answer wrong when the MEANING differs from the prompt.`
  }
  return [
    `ACCEPT SILENTLY — these are free variation in Indonesian, never errors:`,
    `• saya / aku, and kamu / Anda, unless the scene clearly fixes the register.`,
    `• tidak / nggak / gak / tak, and sudah / udah.`,
    `• A dropped subject where it is recoverable from context ("Mau ke mana?").`,
    `• The bare verb where the affixed form is textbook — "beli" for "membeli", "kasih" for "memberikan". This is how people actually speak.`,
    `• Adverb position: "besok saya pergi" and "saya pergi besok" are both fine.`,
    `• Any word order or word choice a native speaker would use for the same meaning.`,
    `ALWAYS CORRECT — these are real errors and must be marked:`,
    `• "tidak" where the negated word is a noun (needs "bukan"), and the reverse.`,
    `• "kita" (you and me) where the meaning is "kami" (not you), and the reverse.`,
    `• "adalah" placed before an adjective.`,
    `• Possessor before the noun ("saya nama" for "nama saya").`,
    `• English word order in questions ("Apa kamu mau?" for "Kamu mau apa?"), or a missing question word.`,
    `• A verb affix that changes the meaning (di- passive where the sense is active).`,
  ].join('\n')
}

/** Grade a finished dialogue in one call. Meaning is what is graded; the
 *  reference line is handed over as ONE acceptable answer, because a grader
 *  that treats it as ground truth marks good paraphrases wrong. */
export async function gradeTranslation(opts: {
  deck: Deck
  scene: string
  level: 1 | 2 | 3
  lines: {
    speaker: string
    english: string
    reference: string
    answer: string
    /** Whether the learner was shown the whole reference line. */
    shown: boolean
    /** Target words they half-revealed or fully opened. */
    revealed: string[]
  }[]
}): Promise<{
  lines: { index: number; verdict: 'right' | 'close' | 'missed'; note: string; corrected?: string }[]
  overall: string
  pattern?: string
}> {
  const { deck, scene, level, lines } = opts
  const native = meaningLanguageOf(deck)
  const lang = deck.language
  const body = lines
    .map((l, i) =>
      [
        `${i}. ${l.speaker} — ${lineTag(native)}: ${l.english}`,
        `   REFERENCE: ${l.reference}`,
        `   LEARNER WROTE: ${l.answer.trim() || '(nothing)'}`,
        l.shown ? `   (the learner was shown the reference for this line)` : '',
        l.revealed.length > 0 ? `   (took help on: ${l.revealed.join(', ')})` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n')

  const prompt = [
    `A learner of ${lang} translated ${withArticle(native)} dialogue into ${lang}, line by line. Grade it.`,
    `Scene: ${scene}`,
    body,
    `GRADE MEANING, NOT WORDING. The REFERENCE line is one acceptable answer among many — it is not the only correct rendering, and an answer that differs from it while carrying the same meaning is fully correct.`,
    acceptanceSpec(lang),
    `The dialogue was written to grammar level ${level} of 3, but do not penalise a learner for using a construction ABOVE that level correctly.`,
    `For each line return: its "index", a "verdict" of "right" (the meaning lands), "close" (meaning lands, but something is off — a wrong tense marker, an awkward word choice, a small grammar slip) or "missed" (the meaning changed, or nothing usable was written), and a "note" of one short sentence in plain ${native} saying what happened. Point at the specific word that caused it. For "close" and "missed", also return "corrected": the learner's own line repaired, staying as close to what they wrote as possible rather than swapping in the reference.`,
    `Where the learner wrote nothing, verdict "missed" and note that it was skipped. Where they were shown the reference, grade what they wrote anyway but say the line was revealed.`,
    `"overall": two or three sentences addressed to the learner, in a warm, plain voice — what they did well and the one habit costing them most. No scores, no percentages, no bullet lists.`,
    `"pattern": the single grammar or vocabulary habit worth drilling next, in one short phrase (e.g. ${langCodeFor(lang) === 'en' ? `"the -s after he, she and it"` : `"using tidak where the negated word is a noun"`}). Omit it if there is no clear pattern.`,
    NATIVE_RULE(native, `every "note", "overall" and "pattern" (quoting ${lang} words as they are)`),
  ]
    .filter(Boolean)
    .join('\n')

  return callGeminiJson(prompt, GRADE_SCHEMA)
}

const EXPLAIN_SENTENCE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    translation: { type: 'STRING' },
    nuance: { type: 'STRING' },
  },
  required: ['translation', 'nuance'],
}

/** Translate one sentence in context and briefly explain its particle, register,
 *  or phrasing nuance for an intermediate+ learner. */
export async function explainSentence(opts: {
  deck: Deck
  sentence: string
  context?: string
}): Promise<{ translation: string; nuance: string }> {
  const { deck, sentence, context } = opts
  const native = meaningLanguageOf(deck)
  const code = langCodeFor(deck.language)
  const isId = code === 'id'
  const isZh = code === 'zh'
  const isEn = code === 'en'
  const nuanceHint = isId
    ? 'e.g. spoken particles like kok, sih, lho, dong, deh, padahal, aja; politeness/register; implied emotion; or affix nuance'
    : isZh
      ? 'e.g. spoken particles like 嘛, 呗, 呢, 吧, 啊, 倒, 居然; tone/politeness/pushback; or colloquial 口语 phrasing'
      : isEn
        ? 'e.g. a phrasal verb or idiom and what it means as a whole; a tense choice; tone, politeness or understatement'
        : 'particles, register, idioms, or phrasing nuance'
  const prompt = [
    `A learner reading a ${deck.language} story tapped a word in this sentence and wants the sentence translated and explained.`,
    context?.trim() ? `Surrounding context:\n${context.trim()}` : '',
    `Target sentence:\n"${sentence.trim()}"`,
    `Return:`,
    `- "translation": natural, idiomatic ${native} translation of the exact target sentence (use the surrounding context only to resolve pronouns and tone).`,
    `- "nuance": 1–2 concise plain-${native} sentences explaining what gives this sentence its real flavor or subtext (${nuanceHint}). Return an empty string "" if the sentence is completely literal and straightforward.`,
  ]
    .filter(Boolean)
    .join('\n')

  const out = await callGeminiJson<{ translation: string; nuance: string }>(
    prompt,
    EXPLAIN_SENTENCE_SCHEMA,
    {
      tier: 'fast',
      effort: 'minimal',
      label: 'explain-sentence',
      budgetMs: 30_000,
      tries: 2,
    },
  )
  return {
    translation: (out.translation ?? '').trim(),
    nuance: (out.nuance ?? '').trim(),
  }
}

export interface ZhCharCompound {
  word: string
  pinyin: string
  meaning: string
}

export interface ZhCharInfo {
  char: string
  pinyin: string
  meaning: string
  components: string
  compounds: ZhCharCompound[]
}

const DEFINE_ZH_CHARS_SCHEMA = {
  type: 'OBJECT',
  properties: {
    characters: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          char: { type: 'STRING' },
          pinyin: { type: 'STRING' },
          meaning: { type: 'STRING' },
          components: { type: 'STRING' },
          compounds: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                word: { type: 'STRING' },
                pinyin: { type: 'STRING' },
                meaning: { type: 'STRING' },
              },
              required: ['word', 'pinyin', 'meaning'],
            },
          },
        },
        required: ['char', 'pinyin', 'meaning', 'components', 'compounds'],
      },
    },
  },
  required: ['characters'],
}

/** Look up single-character breakdowns (pinyin, core meaning, radical/structure
 *  components, and everyday spoken compounds) for Chinese characters in one fast call. */
export async function defineZhCharacters(opts: {
  deck: Deck
  word: string
  chars: string[]
  sentence?: string
}): Promise<Map<string, ZhCharInfo>> {
  const { deck, word, chars, sentence } = opts
  const native = meaningLanguageOf(deck)
  const uniqueChars = [...new Set(chars.map((c) => c.trim()).filter(Boolean))]
  if (uniqueChars.length === 0) return new Map()
  const prompt = [
    `A Mandarin Chinese learner tapped the word "${word}"${sentence?.trim() ? ` (in "${sentence.trim()}")` : ''} and is swiping through its individual Simplified characters: ${uniqueChars.join(', ')}.`,
    `For EACH character in [${uniqueChars.join(', ')}], return:`,
    `- "char": exact single Simplified Chinese character.`,
    `- "pinyin": tone-marked pinyin (start with its reading in "${word}" when applicable; add one other super common reading in parentheses only if widely used, e.g. "fā (fà: hair)").`,
    `- "meaning": concise core meanings of this character on its own (3–8 words, semicolon-separated).`,
    `- "components": short structural/radical cue explaining why it looks/means what it does (e.g. "火 (fire) + 火 (fire) → double heat, inflammation").`,
    `- "compounds": 3–4 super common everyday spoken (口语) words containing this character, each with "word", "pinyin", and concise ${native} "meaning".`,
    NATIVE_RULE(native, 'every "meaning" and "components"'),
  ]
    .filter(Boolean)
    .join('\n')

  const parsed = await callGeminiJson<{ characters: ZhCharInfo[] }>(prompt, DEFINE_ZH_CHARS_SCHEMA, {
    tier: 'fast',
    effort: 'minimal',
    label: 'define-zh-chars',
    budgetMs: 25_000,
    tries: 2,
  })
  const map = new Map<string, ZhCharInfo>()
  for (const item of parsed.characters ?? []) {
    const ch = item.char?.trim()
    if (!ch) continue
    map.set(ch, {
      char: ch,
      pinyin: (item.pinyin ?? '').trim(),
      meaning: (item.meaning ?? '').trim(),
      components: (item.components ?? '').trim(),
      compounds: (item.compounds ?? [])
        .filter((c) => c.word?.trim() && c.meaning?.trim())
        .slice(0, 4)
        .map((c) => ({
          word: c.word.trim(),
          pinyin: (c.pinyin ?? '').trim(),
          meaning: c.meaning.trim(),
        })),
    })
  }
  return map
}

export class ApiError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
