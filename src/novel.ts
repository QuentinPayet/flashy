import {
  NATIVE_RULE,
  CHUNK_BUDGET_MS,
  CHUNK_TRIES,
  MAX_EXTENSIONS,
  STORY_SCHEMA,
  bandFor,
  callGeminiJson,
  createTrace,
  extendStory,
  isRefusal,
  levelSpec,
  simplifyStory,
  swappedWords,
  unsuitableForStory,
  type CallMeta,
  type StoryDraft,
  type StoryStep,
  type Trace,
  type VocabLevel,
} from './ai'
import type {
  CharacterState,
  Deck,
  NovelBlueprint,
  NovelChapterPlan,
  NovelChapterRole,
  NovelCharacter,
  NovelLedger,
  NovelSetup,
  NovelVibe,
  ScenePlan,
  StoryBible,
  StoryFormat,
  StoryRegister,
} from './db'
import { EN_STORY_TEXTURE } from './englishRules'
import { DEFAULT_MEANING_LANGUAGE, meaningLanguageOf, withArticle } from './meaningLanguage'
import { langCodeFor } from './speech'
import { countWords } from './text'

export const DEFAULT_STORY_FORMAT: StoryFormat = 'script'

export const NOVEL_VIBES: readonly {
  id: NovelVibe
  label: string
  hint: string
  guidance: string
}[] = [
  {
    id: 'auto',
    label: 'Auto',
    hint: 'Let the topic decide the genre and mood',
    guidance: '',
  },
  {
    id: 'slice_of_life',
    label: 'Slice of life',
    hint: 'Grounded everyday life, warm detail, subtle friction',
    guidance:
      'VIBE — Slice of life: focus on daily rhythms, domestic warmth, ordinary stakes, and quiet personal growth.',
  },
  {
    id: 'mystery',
    label: 'Mystery',
    hint: 'A concrete puzzle, fair clues, red herrings, and deduction',
    guidance:
      'VIBE — Mystery: build around a concrete puzzle or disappearance; plant fair clues and believable red herrings that pay off logically.',
  },
  {
    id: 'romance',
    label: 'Slow-burn romance',
    hint: 'Unspoken attraction, misread signals, earned closeness',
    guidance:
      'VIBE — Slow-burn romance: center on emotional tension between two people, misread intentions, guarded pride, and earned vulnerability.',
  },
  {
    id: 'workplace',
    label: 'Workplace',
    hint: 'Office politics, ambition, competing loyalties',
    guidance:
      'VIBE — Workplace & ambition: drive conflict through professional stakes, hierarchy, credit, mentorship, and career crossroads.',
  },
  {
    id: 'comedy',
    label: 'Comedy',
    hint: 'Escalating social awkwardness, dry wit, stubborn pride',
    guidance:
      'VIBE — Comedy & chaos: build humor from stubborn personalities, escalating social misunderstandings, and deadpan timing — never silly slapstick.',
  },
  {
    id: 'thriller',
    label: 'Tension',
    hint: 'High-stakes secrets, ticking clocks, shifting trust',
    guidance:
      'VIBE — Psychological tension: build suspense through secrets, competing motives, and tightening pressure — keep every character smart and grounded, never cartoon villains.',
  },
  {
    id: 'historical',
    label: 'Historical',
    hint: 'Ordinary lives inside a real Indonesian era and place',
    guidance:
      'VIBE — Historical: anchor the story in a specific historical era and place (well-established context), focusing on ordinary people navigating real social change.',
  },
  {
    id: 'erotica',
    label: 'Erotica',
    hint: 'Sensual, adult desire, intimacy, and charged chemistry',
    guidance:
      'VIBE — Erotica: foreground adult consensual desire, physical intimacy, and erotic tension between characters; write candid, sensual, emotionally grounded scenes rather than fading to black.',
  },
  {
    id: 'violent',
    label: 'Violent',
    hint: 'Visceral conflict, brutality, physical danger, and survival',
    guidance:
      'VIBE — Violent: embrace visceral physical stakes, real danger, bloodshed, and harsh consequences (e.g., crime, gang territory, fighting, survival) without sanitizing conflict or softening blows.',
  },
  {
    id: 'supernatural',
    label: 'Supernatural',
    hint: 'Spirits, folklore curses, haunted places, and uncanny dread',
    guidance:
      'VIBE — Supernatural: weave uncanny phenomena, local folklore, spirits, or inexplicable occurrences directly into the real-world setting so characters must confront forces beyond rational explanation.',
  },
]

export function vibeGuidance(vibe: NovelVibe | undefined): string {
  if (!vibe || vibe === 'auto') return ''
  return NOVEL_VIBES.find((v) => v.id === vibe)?.guidance ?? ''
}

export const NOVEL_CHAPTER_ROLES: readonly NovelChapterRole[] = [
  'grounding',
  'inciting',
  'slow_burn',
  'complication',
  'quiet_character',
  'midpoint',
  'aftermath',
  'escalation',
  'climax',
  'resolution',
]

export const NOVEL_MAX_OPTIONAL_WORDS = 8

/** Pick at most `max` study words for the prose writer as gentle suggestions.
 *  Focus words (leeches) come first, then words due for recurrence; anything
 *  banned for the language/register (like written-register Indonesian in a
 *  casual book) is filtered out. */
export function selectOptionalWords(opts: {
  focusWords?: string[]
  recurWords?: string[]
  language: string
  register: StoryRegister
  max?: number
}): string[] {
  const { focusWords = [], recurWords = [], language, register, max = NOVEL_MAX_OPTIONAL_WORDS } = opts
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of [...focusWords, ...recurWords]) {
    const w = raw.trim()
    if (!w) continue
    const k = w.toLowerCase()
    if (seen.has(k)) continue
    if (unsuitableForStory(w, language, register)) continue
    seen.add(k)
    out.push(w)
    if (out.length >= max) break
  }
  return out
}

/** Immutably merge director updates for upcoming chapters (`number > currentChapter`)
 *  into the blueprint without touching completed or current chapters. */
export function mergeBlueprintChapters(
  blueprint: NovelBlueprint,
  currentChapter: number,
  updates?: NovelChapterPlan[],
): NovelBlueprint {
  if (!updates || updates.length === 0) return blueprint
  const patchByNum = new Map<number, NovelChapterPlan>()
  for (const ch of updates) {
    if (ch.number > currentChapter && ch.number <= blueprint.totalChapters) {
      patchByNum.set(ch.number, {
        ...ch,
        role: normalizeRole(ch.role, ch.number, blueprint.totalChapters),
        focusCharacters: ch.focusCharacters ?? [],
      })
    }
  }
  if (patchByNum.size === 0) return blueprint
  const chapters = blueprint.chapters
    .map((ch) => (ch.number > currentChapter && patchByNum.has(ch.number) ? patchByNum.get(ch.number)! : ch))
    .sort((a, b) => a.number - b.number)
  return { ...blueprint, chapters }
}

/** Immutably append the latest chapter's factual chronicle entry. */
export function appendChronicle(previous: NovelLedger | undefined, chapterSummary: string): string[] {
  const prev = previous?.chronicle ?? []
  const entry = chapterSummary.trim()
  return entry ? [...prev, entry] : [...prev]
}

/** Return the trailing `paragraphs` paragraphs of a chapter for prose continuity. */
export function trimProseTail(text: string, paragraphs = 3): string {
  const paras = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
  if (paras.length <= paragraphs) return paras.join('\n\n')
  return paras.slice(-paragraphs).join('\n\n')
}

/** Project a V2 blueprint + ledger onto V1's spoiler-safe `StoryBible` shape so
 *  existing reader UI helpers ("Previously…", "Who's who") continue working cleanly. */
export function ledgerToCompatBible(blueprint: NovelBlueprint, ledger: NovelLedger): StoryBible {
  return {
    logline: ledger.chronicle.at(-1) ?? '',
    cast: blueprint.cast.map((c) => ({
      name: c.name,
      role: c.role,
      wants: c.publicBio || c.want,
    })),
    places: blueprint.setting ? [blueprint.setting] : [],
    facts: [],
    openThreads: ledger.openQuestions,
  }
}

function normalizeRole(role: string | undefined, num: number, total: number): NovelChapterRole {
  if (role && (NOVEL_CHAPTER_ROLES as readonly string[]).includes(role)) {
    return role as NovelChapterRole
  }
  if (num === 1) return 'grounding'
  if (num === total) return 'resolution'
  return 'slow_burn'
}

const CHAPTER_PLAN_ITEM_SCHEMA = {
  type: 'OBJECT',
  properties: {
    number: { type: 'INTEGER' },
    role: { type: 'STRING', enum: [...NOVEL_CHAPTER_ROLES] },
    intention: { type: 'STRING' },
    endingFeel: { type: 'STRING' },
    focusCharacters: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['number', 'role', 'intention', 'endingFeel', 'focusCharacters'],
}

const BLUEPRINT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    bookTitle: { type: 'STRING' },
    blurb: { type: 'STRING' },
    setting: { type: 'STRING' },
    tone: { type: 'STRING' },
    centralQuestion: { type: 'STRING' },
    endingDestination: { type: 'STRING' },
    pov: { type: 'STRING', enum: ['first', 'third'] },
    narratorName: { type: 'STRING' },
    cast: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' },
          role: { type: 'STRING' },
          publicBio: { type: 'STRING' },
          want: { type: 'STRING' },
          flawOrFear: { type: 'STRING' },
          arc: { type: 'STRING' },
          voice: { type: 'STRING' },
          backstory: { type: 'STRING' },
        },
        required: ['name', 'role', 'publicBio', 'want', 'flawOrFear', 'arc', 'voice', 'backstory'],
      },
    },
    setups: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          id: { type: 'STRING' },
          detail: { type: 'STRING' },
          plantChapter: { type: 'INTEGER' },
          payoffChapter: { type: 'INTEGER' },
          meaning: { type: 'STRING' },
        },
        required: ['id', 'detail', 'plantChapter', 'payoffChapter', 'meaning'],
      },
    },
    chapters: {
      type: 'ARRAY',
      items: CHAPTER_PLAN_ITEM_SCHEMA,
    },
  },
  required: [
    'bookTitle',
    'blurb',
    'setting',
    'tone',
    'centralQuestion',
    'endingDestination',
    'pov',
    'cast',
    'setups',
    'chapters',
  ],
}

type RawBlueprint = Omit<NovelBlueprint, 'totalChapters'>

function normalizeBlueprint(
  raw: RawBlueprint,
  totalChapters: number,
  register: StoryRegister,
  vibe?: NovelVibe,
  format?: StoryFormat,
): NovelBlueprint {
  const cast: NovelCharacter[] = (raw.cast ?? []).map((c) => ({
    name: (c.name ?? '').trim(),
    role: (c.role ?? '').trim(),
    publicBio: (c.publicBio ?? '').trim(),
    want: (c.want ?? '').trim(),
    flawOrFear: (c.flawOrFear ?? '').trim(),
    arc: (c.arc ?? '').trim(),
    voice: (c.voice ?? '').trim(),
    backstory: (c.backstory ?? '').trim(),
  }))

  const isScript = format === 'script'
  const pov: 'first' | 'third' = isScript
    ? 'third'
    : register === 'friend'
      ? 'first'
      : raw.pov === 'first'
        ? 'first'
        : 'third'
  let narratorName = raw.narratorName?.trim() || undefined
  if (pov === 'first') {
    const matched = cast.find((c) => c.name.toLowerCase() === narratorName?.toLowerCase())
    narratorName = matched?.name ?? cast[0]?.name
  } else {
    narratorName = undefined
  }

  const byNum = new Map<number, NovelChapterPlan>()
  for (const ch of raw.chapters ?? []) {
    if (ch.number >= 1 && ch.number <= totalChapters && !byNum.has(ch.number)) {
      byNum.set(ch.number, {
        number: ch.number,
        role: normalizeRole(ch.role, ch.number, totalChapters),
        intention: (ch.intention ?? '').trim(),
        endingFeel: (ch.endingFeel ?? '').trim(),
        focusCharacters: (ch.focusCharacters ?? []).map((n) => n.trim()).filter(Boolean),
      })
    }
  }
  const chapters: NovelChapterPlan[] = []
  for (let n = 1; n <= totalChapters; n++) {
    chapters.push(
      byNum.get(n) ?? {
        number: n,
        role: normalizeRole(undefined, n, totalChapters),
        intention: n === totalChapters ? 'Resolve the central question and land the ending.' : 'Deepen the situation and character relationships.',
        endingFeel: n === totalChapters ? 'final closure' : 'quiet character beat',
        focusCharacters: cast.slice(0, 2).map((c) => c.name),
      },
    )
  }

  const setups: NovelSetup[] = (raw.setups ?? [])
    .filter((s) => s.detail?.trim())
    .map((s, idx) => {
      const plant = Math.min(totalChapters, Math.max(1, s.plantChapter || 1))
      const payoff = Math.min(totalChapters, Math.max(plant, s.payoffChapter || totalChapters))
      return {
        id: (s.id || `setup-${idx + 1}`).trim(),
        detail: s.detail.trim(),
        plantChapter: plant,
        payoffChapter: payoff,
        meaning: (s.meaning ?? '').trim(),
      }
    })

  return {
    bookTitle: (raw.bookTitle ?? 'Untitled').trim(),
    blurb: (raw.blurb ?? '').trim(),
    setting: (raw.setting ?? '').trim(),
    tone: (raw.tone ?? '').trim(),
    centralQuestion: (raw.centralQuestion ?? '').trim(),
    endingDestination: (raw.endingDestination ?? '').trim(),
    totalChapters,
    ...(vibe && vibe !== 'auto' ? { vibe } : {}),
    ...(format ? { format } : {}),
    pov,
    ...(narratorName ? { narratorName } : {}),
    cast,
    setups,
    chapters,
  }
}

function architectRules(opts: {
  language: string
  totalChapters: number
  lengthWords: number
  register: StoryRegister
  vibe?: NovelVibe
  format?: StoryFormat
}): string[] {
  const {
    language,
    totalChapters,
    lengthWords,
    register,
    vibe,
    format = DEFAULT_STORY_FORMAT,
  } = opts
  const isId = langCodeFor(language) === 'id'
  const isScript = format === 'script'
  const effectiveReg: StoryRegister = isScript && register === 'friend' ? 'casual' : register
  const isMulti = totalChapters >= 5
  const quietMin = Math.max(1, Math.ceil(totalChapters * 0.25))
  const vibeLine = vibeGuidance(vibe)
  const intenseVibe =
    vibe === 'violent' || vibe === 'thriller' || vibe === 'supernatural' || vibe === 'erotica'

  return [
    isScript
      ? `STRUCTURE — Design a complete, finite spoken-dialogue series (everyday sitcom/drama script with zero narration) of EXACTLY ${totalChapters} ${totalChapters === 1 ? 'episode' : 'episodes'} (~${lengthWords} words each), with a clear beginning, middle, and earned ending.`
      : `STRUCTURE — Design a complete, finite story of EXACTLY ${totalChapters} ${totalChapters === 1 ? 'chapter' : 'chapters'} (~${lengthWords} words each), with a clear beginning, middle, and earned definitive ending.`,
    vibeLine,
    isMulti
      ? isScript
        ? `ANTI-FORMULA PACING — Do NOT make every episode an artificial crisis or cliffhanger. Include AT LEAST ${quietMin} relaxed everyday-life episodes (using roles "quiet_character", "slow_burn", or "aftermath") built around hanging out, errands, mealtime banter, and small relationship shifts. Every "endingFeel" MUST be a spoken beat (a teasing parting line, an unresolved question, a casual promise to meet later) — never a silent visual image. Never resolve a major tension in the very next episode.`
        : `ANTI-FORMULA PACING — Do NOT make every chapter an artificial twist, crisis, or cliffhanger. Real novels breathe: include AT LEAST ${quietMin} quiet or reflective chapters (using roles "quiet_character", "slow_burn", or "aftermath") where NO new external crisis erupts and the chapter stays with consequences, daily life, subtext, or a relationship shift. Vary "endingFeel" naturally (a quiet domestic image, an unresolved conversation, a private realization, an earned turn) instead of repeating cliffhangers. Never resolve a major tension in the very next chapter after introducing it.`
      : `FOCUSED ARC — For a single-chapter story, keep the cast tight (2–3 people) and build around one clear human turn that lands cleanly at the end.`,
    isMulti
      ? `DRAMATIC IRONY — Build 1 or 2 slow-burning knowledge asymmetries across the cast (something one character hides, misinterprets, or falsely assumes while the reader sees the gap) so ordinary scenes crackle with unspoken tension without needing contrived disasters.`
      : '',
    intenseVibe
      ? `SCALE CEILING — Set an explicit "tone" and scale guardrail matching the chosen "${vibe}" vibe. Honor its full intensity, stakes, and genre conventions instead of softening them into polite domestic drama.`
      : isScript
        ? `EVERYDAY SMALL TALK & SCALE CEILING — Set an explicit "tone" and scale guardrail centered on super relatable daily life, everyday small talk, and light human friction (ordering food, splitting bills, kos life, work/commuting, family expectations, minor misunderstandings, warm humor) so the dialogue is directly usable in daily conversation — never escalate into sudden crimes, secret inheritances, blackmail, or heavy soap-opera melodrama.`
        : `SCALE CEILING — Set an explicit "tone" and scale guardrail matching the prompt. Unless the reader explicitly asked for crime, thriller, or danger, keep the stakes grounded in ordinary human life (money pressure, family expectations, pride, unspoken feelings, hard choices) — never escalate into sudden crimes, secret inheritances, blackmail, or soap-opera melodrama.`,
    `CHARACTER PSYCHOLOGY — ${isMulti ? '3 to 5 core characters' : '2 to 3 characters'} with names natural for ${language} speakers. Give each character a concrete external "want", an internal "flawOrFear" that causes realistic misjudgements, a multi-chapter "arc", and pre-story "backstory" so interactions have subtext from Chapter 1. Characters must always act on what they know and feel — never foolishly for plot convenience.`,
    isId
      ? isScript
        ? `INDONESIAN CULTURAL TEXTURE — Ground the series in real, chatty Indonesian daily settings (e.g., warung kopi, kos, Grab/ojol rides, minimarket/pasar, office pantry, family meals, nongkrong, splitting bills) in a specific city (Jakarta, Yogyakarta, Surabaya, Bandung, Bali, Makassar) with lived social texture (sungkan, basa-basi, practical everyday talk).`
        : `INDONESIAN CULTURAL TEXTURE — Ground the story in a real, specific Indonesian city or region (e.g., Jakarta, Yogyakarta, Surabaya, Bandung, Bali, Makassar) with lived social texture (sungkan, basa-basi, warung/warkop/kos/commuter/family dynamics) rather than a generic placeless setting.`
      : langCodeFor(language) === 'en'
        ? EN_STORY_TEXTURE
        : '',
    isId
      ? `INDONESIAN VOICE PROFILES — Because dialogue is in Indonesian (book register: ${effectiveReg}), give EVERY character a genuinely distinct "voice" profile specifying their pronouns (aku/kamu, saya/Anda, gue/lo if young Jakarta friends), address terms (Pak, Bu, Mas, Mbak, Kak, Dek), and speech habits (e.g., polite and indirect vs. blunt, teasing, or clipped with kok/sih/lho) consistent with the "${effectiveReg}" register.`
      : `VOICE PROFILES — Give EVERY character a distinct "voice" profile (formality, warmth, pacing, characteristic verbal habits) consistent with the "${effectiveReg}" register.`,
    isScript
      ? ''
      : effectiveReg === 'friend'
        ? `POV — The story is told out loud by one character in the first person ("pov": "first"). Choose one main cast member as "narratorName" who is naturally positioned to witness or directly hear about the story's key events.`
        : `POV — Choose "first" or "third" ("pov") to fit the story best. If "first", name the narrator from the cast in "narratorName".`,
    isMulti
      ? `PLANNED SETUPS (Chekhov's guns) — Design 2 to 4 concrete setups ("detail", "plantChapter" < "payoffChapter", both within 1..${totalChapters}) — an object, habit, promise, or overlooked fact that feels ordinary when planted and gains weight when paid off later.`
      : `SETUPS — Include 0 or 1 subtle concrete detail ("plantChapter": 1, "payoffChapter": 1) that echoes at the end.`,
    `SPOILER-FREE PUBLIC FIELDS — "bookTitle", "blurb" (2–3 sentences), and every character's "publicBio" (1 sentence) are shown to the reader BEFORE Chapter 1. Keep them strictly free of twists, hidden motives, or ending spoilers.`,
  ].filter(Boolean)
}

/** Build the Stage 1a Architect prompt without sending it. */
export function buildArchitectPrompt(opts: {
  deck: Deck
  topic?: string
  totalChapters: number
  lengthWords: number
  register: StoryRegister
  vibe?: NovelVibe
  format?: StoryFormat
  avoidThemes?: string[]
  avoidNames?: string[]
}): string {
  const {
    deck,
    topic,
    totalChapters,
    lengthWords,
    register,
    vibe,
    format = DEFAULT_STORY_FORMAT,
    avoidThemes = [],
    avoidNames = [],
  } = opts
  const isScript = format === 'script'
  return [
    isScript
      ? `You are a showrunner architecting a ${totalChapters === 1 ? 'short spoken-dialogue script' : `${totalChapters}-episode everyday drama/sitcom script`} (pure spoken conversation, zero prose narration) to be written in ${deck.language} for an adult language learner.`
      : `You are a novelist architecting a ${totalChapters === 1 ? 'short story' : `${totalChapters}-chapter novel`} to be written in ${deck.language} for an adult reader.`,
    `Do all planning in ${meaningLanguageOf(deck)} (except character names and target-language voice hints), with zero vocabulary restrictions — worry only about dramatic logic, psychology, pacing, and truth.`,
    topic?.trim()
      ? `Reader's premise / topic: "${topic.trim()}". Honor what they asked for.`
      : isScript
        ? `No topic was given — invent an original, grounded, chatty everyday-life premise set naturally among ${deck.language} speakers (friends, coworkers, neighbors, family, cafés, errands).`
        : `No topic was given — invent an original, grounded, emotionally resonant human story set naturally among ${deck.language} speakers.`,
    avoidThemes.length > 0 ? `Recent stories covered: ${avoidThemes.join('; ')}. Choose a distinctly different premise.` : '',
    avoidNames.length > 0 ? `Avoid reusing these character names: ${avoidNames.join(', ')}.` : '',
    ...architectRules({ language: deck.language, totalChapters, lengthWords, register, vibe, format }),
    `Number "chapters" sequentially from 1 to ${totalChapters}, with exactly ${totalChapters} entries.`,
  ]
    .filter(Boolean)
    .join('\n')
}

/** Stage 1a: Design the entire novel blueprint in English before Chapter 1 is written. */
export async function architectNovel(opts: {
  deck: Deck
  topic?: string
  totalChapters: number
  lengthWords: number
  register: StoryRegister
  vibe?: NovelVibe
  format?: StoryFormat
  avoidThemes?: string[]
  avoidNames?: string[]
  onMeta?: (m: CallMeta) => void
}): Promise<NovelBlueprint> {
  const { totalChapters, register, vibe, format = DEFAULT_STORY_FORMAT, onMeta } = opts
  const prompt = buildArchitectPrompt({ ...opts, format })

  const raw = await callGeminiJson<RawBlueprint>(prompt, BLUEPRINT_SCHEMA, {
    tier: 'plan',
    effort: 'medium',
    label: 'architect',
    onMeta,
  })
  return normalizeBlueprint(raw, totalChapters, register, vibe, format)
}

/** Stage 1b: Revise an existing pre-Chapter-1 blueprint based on the reader's feedback. */
export async function reviseNovelBlueprint(opts: {
  deck: Deck
  blueprint: NovelBlueprint
  feedback: string
  register: StoryRegister
  lengthWords: number
  onMeta?: (m: CallMeta) => void
}): Promise<NovelBlueprint> {
  const { deck, blueprint, feedback, register, lengthWords, onMeta } = opts
  const vibe = blueprint.vibe
  const format: StoryFormat = blueprint.format ?? 'prose'
  const prompt = [
    `You are revising a ${blueprint.totalChapters}-chapter ${format === 'script' ? 'dialogue script' : 'story'} blueprint (to be written in ${deck.language}) before Chapter 1 is drafted.`,
    `Current blueprint:\n${JSON.stringify(blueprint, null, 2)}`,
    `Reader's requested tweaks: "${feedback.trim()}"`,
    `Update the blueprint so it genuinely honors the reader's feedback while keeping character psychology coherent, pacing varied, and the ending earned.`,
    ...architectRules({
      language: deck.language,
      totalChapters: blueprint.totalChapters,
      lengthWords,
      register,
      vibe,
      format,
    }),
    `Keep "chapters" at exactly ${blueprint.totalChapters} items numbered 1..${blueprint.totalChapters}. Keep "blurb" and every "publicBio" strictly spoiler-free.`,
    NATIVE_RULE(meaningLanguageOf(deck), 'every descriptive field, as the current blueprint is'),
  ]
    .filter(Boolean)
    .join('\n')

  const raw = await callGeminiJson<RawBlueprint>(prompt, BLUEPRINT_SCHEMA, {
    tier: 'plan',
    effort: 'medium',
    label: 'revise-architect',
    onMeta,
  })
  return normalizeBlueprint(raw, blueprint.totalChapters, register, vibe, format)
}

const DIRECTOR_SCHEMA = {
  type: 'OBJECT',
  properties: {
    scenePlan: {
      type: 'OBJECT',
      properties: {
        chapterNumber: { type: 'INTEGER' },
        role: { type: 'STRING', enum: [...NOVEL_CHAPTER_ROLES] },
        outlineRevisionNote: { type: 'STRING' },
        scenes: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              setting: { type: 'STRING' },
              present: { type: 'ARRAY', items: { type: 'STRING' } },
              characterPositions: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  properties: {
                    name: { type: 'STRING' },
                    sceneGoal: { type: 'STRING' },
                    epistemicLimit: { type: 'STRING' },
                  },
                  required: ['name', 'sceneGoal', 'epistemicLimit'],
                },
              },
              action: { type: 'STRING' },
              shift: { type: 'STRING' },
            },
            required: ['setting', 'present', 'characterPositions', 'action', 'shift'],
          },
        },
        endingImageOrBeat: { type: 'STRING' },
        setupsTouched: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              id: { type: 'STRING' },
              action: { type: 'STRING', enum: ['plant', 'payoff'] },
              how: { type: 'STRING' },
            },
            required: ['id', 'action', 'how'],
          },
        },
      },
      required: ['chapterNumber', 'role', 'scenes', 'endingImageOrBeat'],
    },
    updatedFutureChapters: {
      type: 'ARRAY',
      items: CHAPTER_PLAN_ITEM_SCHEMA,
    },
  },
  required: ['scenePlan', 'updatedFutureChapters'],
}

function sceneBudgetFor(lengthWords: number, format: StoryFormat): string {
  if (format === 'script') {
    if (lengthWords <= 400)
      return `1 to 2 conversational scenes (compact enough for lively back-and-forth dialogue in ~${lengthWords} words)`
    if (lengthWords <= 900) return '2 to 3 conversational scenes'
    if (lengthWords <= 1500) return '3 to 4 conversational scenes'
    return (
      '4 to 6 full conversational scenes (snappy back-and-forth turns, everyday small talk, and occasional brief exchanges with locals like a cashier, driver, or food stall owner so the script reaches ~' +
      lengthWords +
      ' words naturally)'
    )
  }
  if (lengthWords <= 400) return '1 to 2 scenes (compact enough to dramatize vividly in ~' + lengthWords + ' words)'
  if (lengthWords <= 900) return '2 to 3 scenes'
  if (lengthWords <= 1500) return '3 to 4 scenes'
  return (
    '4 to 6 full, unhurried scenes (roughly 350–500 words per scene, with real back-and-forth dialogue, sensory grounding, and quiet beats so the chapter reaches ~' +
    lengthWords +
    ' words naturally)'
  )
}

/** Build the Stage 2 Chapter Director prompt without sending it. */
export function buildDirectorPrompt(opts: {
  blueprint: NovelBlueprint
  chapterNumber: number
  lengthWords: number
  register: StoryRegister
  previousChapter?: { title: string; story: string }
  ledger?: NovelLedger
  nudge?: string
  /** What the plan is written in: the deck's meaning language, since parts of
   *  it are shown to the reader. English when left out. */
  native?: string
}): { prompt: string; planned: NovelChapterPlan } {
  const { blueprint, chapterNumber, lengthWords, register, previousChapter, ledger, nudge, native = DEFAULT_MEANING_LANGUAGE } = opts
  const format: StoryFormat = blueprint.format ?? 'prose'
  const isScript = format === 'script'
  const effectiveReg: StoryRegister = isScript && register === 'friend' ? 'casual' : register
  const planned = blueprint.chapters.find((c) => c.number === chapterNumber) ?? {
    number: chapterNumber,
    role: normalizeRole(undefined, chapterNumber, blueprint.totalChapters),
    intention: 'Advance the story naturally.',
    endingFeel: 'natural beat',
    focusCharacters: [],
  }
  const isFinal = chapterNumber === blueprint.totalChapters
  const isQuiet =
    planned.role === 'quiet_character' || planned.role === 'slow_burn' || planned.role === 'aftermath'

  const prevTail = previousChapter
    ? countWords(previousChapter.story, null) <= 600
      ? previousChapter.story.trim()
      : trimProseTail(previousChapter.story, 6)
    : ''

  const roadmapText = blueprint.chapters
    .map(
      (c) =>
        `${c.number}. [${c.role}] ${c.intention} (End feel: ${c.endingFeel}; Focus: ${c.focusCharacters.join(', ') || 'cast'})${c.number === chapterNumber ? '   ← THIS CHAPTER' : ''}`,
    )
    .join('\n')

  const prompt = [
    `You are the Chapter Director for Chapter ${chapterNumber} of ${blueprint.totalChapters} of "${blueprint.bookTitle}".`,
    isScript
      ? `Work in ${native}. Design a concrete, conversational scene-by-scene plan that the scriptwriter will render purely as spoken dialogue in ~${lengthWords} target-language words.`
      : `Work in ${native}. Design a concrete, psychologically truthful scene-by-scene plan that the prose writer will render in ${lengthWords} target-language words.`,
    isScript
      ? `CANON:\nFormat: Pure spoken script (zero prose narration)\nSetting: ${blueprint.setting}\nTone & scale ceiling: ${blueprint.tone}\nCentral question: ${blueprint.centralQuestion}\nEnding destination: ${blueprint.endingDestination}`
      : `CANON:\nSetting: ${blueprint.setting}\nTone & scale ceiling: ${blueprint.tone}\nCentral question: ${blueprint.centralQuestion}\nEnding destination: ${blueprint.endingDestination}\nPOV: ${blueprint.pov === 'first' ? `First-person (${blueprint.narratorName})` : 'Close third-person'}${effectiveReg === 'friend' ? ' — told aloud by the narrator to a friend' : ''}`,
    `CHARACTER DOSSIERS:\n${blueprint.cast
      .map(
        (c) =>
          `- ${c.name} (${c.role}): wants "${c.want}" | flaw/fear: "${c.flawOrFear}" | arc: ${c.arc} | backstory: ${c.backstory}`,
      )
      .join('\n')}`,
    blueprint.setups.length > 0
      ? `PLANNED SETUPS:\n${blueprint.setups
          .map((s) => `- [${s.id}] plant Ch ${s.plantChapter} → payoff Ch ${s.payoffChapter}: ${s.detail} (${s.meaning})`)
          .join('\n')}`
      : '',
    `CHAPTER ROADMAP:\n${roadmapText}`,
    ledger
      ? [
          `CONTINUITY LEDGER SO FAR:`,
          ledger.chronicle.length > 0
            ? `Chronicle:\n${ledger.chronicle.map((line, i) => `Ch ${i + 1}: ${line}`).join('\n')}`
            : '',
          `Character states right now:\n${ledger.characters
            .map(
              (c) =>
                `- ${c.name}: ${c.situation} (${c.emotionalState}) | knows: [${c.knows.join('; ')}] | believes/assumes: [${c.believesOrAssumes.join('; ')}] | hiding: [${c.hiding.join('; ')}]`,
            )
            .join('\n')}`,
          ledger.relationships.length > 0
            ? `Relationships:\n${ledger.relationships.map((r) => `- ${r.pair}: ${r.standing} (recent: ${r.recentShift})`).join('\n')}`
            : '',
          ledger.setupStatus.length > 0
            ? `Setup status: ${ledger.setupStatus.map((s) => `${s.id}=${s.status}${s.note ? ` (${s.note})` : ''}`).join('; ')}`
            : '',
          ledger.openQuestions.length > 0 ? `Open questions: ${ledger.openQuestions.join('; ')}` : '',
        ]
          .filter(Boolean)
          .join('\n')
      : `This is Chapter 1 — establish the characters' baseline dynamics and world naturally.`,
    prevTail ? `CLOSING OF PREVIOUS CHAPTER ("${previousChapter!.title}"):\n${prevTail}` : '',
    nudge?.trim()
      ? `READER'S EDITORIAL NUDGE FOR THIS CHAPTER: "${nudge.trim()}". Honor this organically within the story's reality and scale, and update future chapters in "updatedFutureChapters" if the arc needs rebalancing.`
      : '',
    `DIRECTOR RULES:`,
    `• SCENE BUDGET: Plan ${sceneBudgetFor(lengthWords, format)}. Fewer, fuller scenes beat rushed summaries.`,
    isScript
      ? `• TWO-SPEAKER MINIMUM: EVERY scene MUST have at least 2 characters actively talking (in person or on a phone/voice call). NEVER plan a solo scene with only 1 character.`
      : '',
    isScript
      ? `• EVERYDAY SMALL TALK & PRACTICAL SITUATIONS: Weave in authentic daily chatter (basa-basi, ordering food/coffee, paying/splitting bills, chatting with an ojol/driver/cashier/neighbor, asking about plans, teasing, complaining about traffic/rain/work) naturally around the chapter's plot beat.`
      : '',
    isScript
      ? `• SPOKEN-ONLY ACTION & ENDING: Every physical action, discovery, and "endingImageOrBeat" MUST happen through spoken dialogue — never a silent visual image or solo physical gesture.`
      : '',
    `• EPISTEMIC LOGIC GATE: For EVERY scene, populate "characterPositions" for every character present: their concrete "sceneGoal" and their "epistemicLimit" (what they do NOT know or falsely assume entering the scene, and therefore CANNOT act on). Characters must never act on narrator knowledge or act foolishly just to trigger plot.`,
    `• SUBTEXT & MICRO-HOOKS: Actively use the ledger's knows / believesOrAssumes / hiding gaps so dialogue has subtext — what someone avoids answering, almost says, or misreads. Even in quiet chapters, end or turn on a natural human pull forward (an unspoken question, a small contradiction, or shifting trust) rather than a flat summary.`,
    `• PROP & DETAIL CONTINUITY: Stay strictly faithful to physical objects, documents, and details established in the Chronicle and previous chapter — never refer to something as handed over or agreed upon unless it actually happened.`,
    `• PACING FIDELITY: Honor this chapter's planned role "${planned.role}" and ending feel "${planned.endingFeel}".${isQuiet ? ' THIS IS A QUIET/BREATHING CHAPTER — DO NOT invent a new external crisis, accident, or artificial cliffhanger. Stay with aftermath, subtext, daily rhythms, or a grounded shift between people.' : ''}${isFinal ? ` THIS IS THE FINAL CHAPTER — resolve "${blueprint.centralQuestion}" and land "${blueprint.endingDestination}" cleanly.` : ''}`,
    !isScript && blueprint.pov === 'first'
      ? `• FIRST-PERSON POV CONSTRAINT: "${blueprint.narratorName}" MUST be physically present in EVERY scene. Off-screen events can only enter if someone tells ${blueprint.narratorName} or ${blueprint.narratorName} sees physical evidence.`
      : '',
    `• LIVING OUTLINE: Only populate "updatedFutureChapters" (chapters strictly > ${chapterNumber}) if continuity drift or the reader's nudge actually requires rebalancing later chapters. Otherwise return an empty array [].`,
  ]
    .filter(Boolean)
    .join('\n')

  return { prompt, planned }
}

/** Stage 2: Chapter Director — builds a causally sound, epistemically checked
 *  scene-by-scene plan in English, adjusting future chapters only if needed. */
export async function directChapter(opts: {
  blueprint: NovelBlueprint
  chapterNumber: number
  lengthWords: number
  register: StoryRegister
  previousChapter?: { title: string; story: string }
  ledger?: NovelLedger
  nudge?: string
  /** What the plan is written in: the deck's meaning language, since parts of
   *  it are shown to the reader. English when left out. */
  native?: string
  onMeta?: (m: CallMeta) => void
}): Promise<{ scenePlan: ScenePlan; updatedFutureChapters: NovelChapterPlan[] }> {
  const { blueprint, chapterNumber, onMeta } = opts
  const { prompt, planned } = buildDirectorPrompt(opts)

  const out = await callGeminiJson<{
    scenePlan: ScenePlan
    updatedFutureChapters: NovelChapterPlan[]
  }>(prompt, DIRECTOR_SCHEMA, {
    tier: 'plan',
    effort: 'medium',
    label: 'direct',
    onMeta,
  })

  const scenePlan: ScenePlan = {
    chapterNumber,
    role: normalizeRole(out.scenePlan?.role ?? planned.role, chapterNumber, blueprint.totalChapters),
    ...(out.scenePlan?.outlineRevisionNote?.trim()
      ? { outlineRevisionNote: out.scenePlan.outlineRevisionNote.trim() }
      : {}),
    scenes: out.scenePlan?.scenes ?? [],
    endingImageOrBeat: (out.scenePlan?.endingImageOrBeat ?? planned.endingFeel).trim(),
    ...(out.scenePlan?.setupsTouched?.length ? { setupsTouched: out.scenePlan.setupsTouched } : {}),
  }

  return {
    scenePlan,
    updatedFutureChapters: (out.updatedFutureChapters ?? []).filter(
      (c) => c.number > chapterNumber && c.number <= blueprint.totalChapters,
    ),
  }
}

/** Build the target-language prose prompt from an approved ScenePlan. Exported as
 *  a pure function so PromptPreview and unit tests can inspect it directly. */
export function buildNovelProsePrompt(opts: {
  deck: Deck
  blueprint: NovelBlueprint
  scenePlan: ScenePlan
  lengthWords: number
  vocabLevel: VocabLevel
  register: StoryRegister
  previousEnding?: string
  optionalWords?: string[]
}): string {
  const {
    deck,
    blueprint,
    scenePlan,
    lengthWords,
    vocabLevel,
    register,
    previousEnding,
    optionalWords = [],
  } = opts
  const band = bandFor(vocabLevel)
  const format: StoryFormat = blueprint.format ?? 'prose'
  const isScript = format === 'script'
  const effectiveReg: StoryRegister = isScript && register === 'friend' ? 'casual' : register
  const langCode = langCodeFor(deck.language)
  const isId = langCode === 'id'
  const isZh = langCode === 'zh'

  const presentNames = new Set(
    scenePlan.scenes.flatMap((s) => s.present.map((n) => n.trim().toLowerCase())),
  )
  const relevantCast = blueprint.cast.filter(
    (c) => presentNames.size === 0 || presentNames.has(c.name.trim().toLowerCase()),
  )
  const voices = relevantCast.length > 0 ? relevantCast : blueprint.cast

  const scenesText = scenePlan.scenes
    .map((s, i) => {
      const positions = s.characterPositions
        .map((p) => `    - ${p.name}: wants ${p.sceneGoal} | DOES NOT KNOW / ASSUMES: ${p.epistemicLimit}`)
        .join('\n')
      return [
        `Scene ${i + 1} (${s.setting}) — Present: ${s.present.join(', ')}`,
        positions ? `  Character inner states:\n${positions}` : '',
        `  What happens: ${s.action}`,
        `  What shifts: ${s.shift}`,
      ]
        .filter(Boolean)
        .join('\n')
    })
    .join('\n\n')

  const craftRules = isScript
    ? [
        `SCRIPT FORMAT & CONVERSATION CRAFT:`,
        `- Start each scene with ONE concise bracketed header on its own line in natural ${deck.language}, e.g. ${isZh ? '[公司楼下咖啡店 — 下午]' : isId ? '[Warung kopi dekat kos — sore]' : '[Corner café — late afternoon]'}.`,
        `- Every other paragraph is a single spoken turn separated by a blank line, formatted as ${isZh ? 'Name：spoken line' : 'Name: spoken line'}. Use first names for main cast and plain ${deck.language} role labels for brief side speakers (${isZh ? 'e.g. 店员：, 司机：' : isId ? 'e.g. Penjual:, Kasir:, Mas Ojol:' : 'e.g. Cashier:, Driver:'}).`,
        `- STRICT ZERO-NARRATION RULE: NO narrative paragraphs, NO descriptions of surroundings, weather, lighting, appearance, or feelings, NO stage directions, NO parenthetical actions like ${isId ? '(ketawa) or (hp bunyi)' : '(laughs)'}, and NO quotation marks wrapping lines.`,
        `- SHOW EVERYTHING THROUGH SPEECH: Physical actions, arrivals, objects, and emotions come strictly from what people say out loud (reactions, interruptions, questions, hesitations, teasing, everyday politeness).`,
        `- SNAPPY, USABLE SMALL TALK: Keep turns short and natural (mostly 1–3 short sentences per turn, real conversational back-and-forth, never long speeches). Include realistic everyday small talk (ordering, errands, splitting bills, plans, jokes, quick tangents) so the language is directly usable in daily life.`,
        `- Strictly obey every character's epistemic limit above: nobody acts on information they do not yet have.`,
        isId
          ? `- Let authentic Indonesian basa-basi, sungkan, and everyday texture (e.g. ordering at a warung, paying with QRIS/cash, texting/calling, teasing) flow naturally through what people say.`
          : '',
        `- Keep the closing line natural and idiomatic in ${deck.language} — never a stiff word-for-word translation of ${withArticle(meaningLanguageOf(deck))} summary.`,
      ]
    : [
        `PROSE CRAFT:`,
        `- Dramatize each scene through concrete action, sensory detail, and dialogue — never summarize a scene in two sentences.`,
        lengthWords >= 1000
          ? `- Give every scene full room to breathe — let conversations unfold turn by turn with small physical actions, hesitations, and concrete detail so the chapter reaches roughly ${lengthWords} words naturally without rushing.`
          : '',
        `- Show emotion through what people do, hesitate over, or leave unsaid, never by naming feelings outright.`,
        `- Strictly obey every character's epistemic limit above: nobody acts on information they do not yet have.`,
        isId
          ? `- Where a scene naturally involves texting or a note, short authentic Indonesian chat/WhatsApp messages inside quotes or brief lines are welcome (without turning the chapter into a chat log). Let regional politeness, indirectness (sungkan/basa-basi), and everyday Indonesian texture color the scenes naturally.`
          : '',
        `- Keep the closing line natural and idiomatic in ${deck.language} — never a stiff word-for-word translation of ${withArticle(meaningLanguageOf(deck))} summary.`,
        `- Separate paragraphs with a blank line.`,
      ]

  return [
    isScript
      ? blueprint.totalChapters === 1
        ? `Write a spoken-dialogue script in ${deck.language}, about ${lengthWords} words, titled naturally.`
        : `Write Chapter ${scenePlan.chapterNumber} of ${blueprint.totalChapters} of "${blueprint.bookTitle}" as a pure spoken-dialogue script in ${deck.language}, about ${lengthWords} words.`
      : blueprint.totalChapters === 1
        ? `Write a short story in ${deck.language}, about ${lengthWords} words, titled and told naturally.`
        : `Write Chapter ${scenePlan.chapterNumber} of ${blueprint.totalChapters} of "${blueprint.bookTitle}" in ${deck.language}, about ${lengthWords} words.`,
    `Setting: ${blueprint.setting}. Tone & scale: ${blueprint.tone}. Chapter pacing role: ${scenePlan.role}.`,
    isScript
      ? ''
      : blueprint.pov === 'first'
        ? `POV: First-person, narrated by ${blueprint.narratorName}${effectiveReg === 'friend' ? ' (telling it out loud to a friend)' : ''}. Only describe what ${blueprint.narratorName} directly observes, hears, or thinks.`
        : `POV: Close third-person.`,
    `CHARACTER VOICES (keep each person's way of talking distinct):\n${voices
      .map((c) => `- ${c.name} (${c.role}): ${c.voice}`)
      .join('\n')}`,
    previousEnding?.trim()
      ? `END OF PREVIOUS CHAPTER (pick up seamlessly from this rhythm/situation, without recapping it):\n${previousEnding.trim()}`
      : '',
    `SCENE PLAN TO DRAMATIZE IN ORDER:\n${scenesText}`,
    scenePlan.setupsTouched && scenePlan.setupsTouched.length > 0
      ? `DETAILS TO PLANT OR PAY OFF NATURALLY (in passing, never over-explained):\n${scenePlan.setupsTouched
          .map((s) => `- [${s.action}] ${s.how}`)
          .join('\n')}`
      : '',
    `CLOSING BEAT (write this closing ${isScript ? 'spoken line' : 'moment'} in natural ${deck.language} — NEVER copy the ${meaningLanguageOf(deck)} phrasing below): "${scenePlan.endingImageOrBeat}". No moral, no summary, and do NOT invent an unrequested cliffhanger or extra twist.`,
    levelSpec(deck.language, band, 'story', effectiveReg, format),
    craftRules.filter(Boolean).join('\n'),
    optionalWords.length > 0
      ? `Optional words the reader is studying — weave a few in ONLY where they fit a sentence naturally; never bend dialogue, voice, or plot for a word: ${optionalWords.join(', ')}`
      : '',
    `Return a short chapter title and the ${isScript ? 'script' : 'prose'}, both in ${deck.language}.`,
  ]
    .filter(Boolean)
    .join('\n')
}

/** Stage 3: Write the Indonesian/target-language prose from the ScenePlan. */
export async function writeNovelChapter(opts: {
  deck: Deck
  blueprint: NovelBlueprint
  scenePlan: ScenePlan
  lengthWords: number
  vocabLevel: VocabLevel
  register: StoryRegister
  previousChapterStory?: string
  optionalWords?: string[]
  onMeta?: (m: CallMeta) => void
}): Promise<StoryDraft> {
  const previousEnding = opts.previousChapterStory ? trimProseTail(opts.previousChapterStory, 3) : undefined
  const prompt = buildNovelProsePrompt({
    deck: opts.deck,
    blueprint: opts.blueprint,
    scenePlan: opts.scenePlan,
    lengthWords: opts.lengthWords,
    vocabLevel: opts.vocabLevel,
    register: opts.register,
    previousEnding,
    optionalWords: opts.optionalWords,
  })
  try {
    return await callGeminiJson<StoryDraft>(prompt, STORY_SCHEMA, {
      tier: 'story',
      effort: 'medium',
      label: 'write',
      onMeta: opts.onMeta,
    })
  } catch (e) {
    if (!previousEnding || !isRefusal(e)) throw e
    console.warn('[novel] write refused — retrying without previous chapter excerpt')
    const retryPrompt = buildNovelProsePrompt({
      deck: opts.deck,
      blueprint: opts.blueprint,
      scenePlan: opts.scenePlan,
      lengthWords: opts.lengthWords,
      vocabLevel: opts.vocabLevel,
      register: opts.register,
      optionalWords: opts.optionalWords,
    })
    return callGeminiJson<StoryDraft>(retryPrompt, STORY_SCHEMA, {
      tier: 'story',
      effort: 'medium',
      label: 'write-short',
      onMeta: opts.onMeta,
    })
  }
}

const LEDGER_SCHEMA = {
  type: 'OBJECT',
  properties: {
    characterNames: { type: 'ARRAY', items: { type: 'STRING' } },
    chapterSummary: { type: 'STRING' },
    characters: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' },
          situation: { type: 'STRING' },
          emotionalState: { type: 'STRING' },
          knows: { type: 'ARRAY', items: { type: 'STRING' } },
          believesOrAssumes: { type: 'ARRAY', items: { type: 'STRING' } },
          hiding: { type: 'ARRAY', items: { type: 'STRING' } },
        },
        required: ['name', 'situation', 'emotionalState', 'knows', 'believesOrAssumes', 'hiding'],
      },
    },
    relationships: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          pair: { type: 'STRING' },
          standing: { type: 'STRING' },
          recentShift: { type: 'STRING' },
        },
        required: ['pair', 'standing', 'recentShift'],
      },
    },
    setupStatus: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          id: { type: 'STRING' },
          status: { type: 'STRING', enum: ['unplanted', 'planted', 'paid_off'] },
          note: { type: 'STRING' },
        },
        required: ['id', 'status'],
      },
    },
    openQuestions: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['characterNames', 'chapterSummary', 'characters', 'relationships', 'setupStatus', 'openQuestions'],
}

/** Stage 4: Update the continuity & epistemic ledger from the finished chapter text.
 *  Runs on `fast` tier with `medium` reasoning so knowledge gaps stay accurate. */
export async function updateNovelLedger(opts: {
  deck: Deck
  blueprint: NovelBlueprint
  chapterNumber: number
  chapterTitle: string
  chapterText: string
  previousLedger?: NovelLedger
  scenePlan: ScenePlan
  onMeta?: (m: CallMeta) => void
}): Promise<{ characterNames: string[]; ledger: NovelLedger }> {
  const { deck, blueprint, chapterNumber, chapterTitle, chapterText, previousLedger, scenePlan, onMeta } = opts
  const prompt = [
    `Below is Chapter ${chapterNumber} of ${blueprint.totalChapters} ("${chapterTitle}") of "${blueprint.bookTitle}" in ${deck.language}.`,
    `Update the story's factual & epistemic continuity ledger based strictly on what actually happened in the written chapter text.`,
    `CANON CAST: ${blueprint.cast.map((c) => `${c.name} (${c.role})`).join('; ')}`,
    blueprint.setups.length > 0
      ? `PLANNED SETUPS: ${blueprint.setups.map((s) => `[${s.id}] ${s.detail}`).join('; ')}`
      : '',
    previousLedger
      ? `LEDGER BEFORE THIS CHAPTER:\n${JSON.stringify({
          characters: previousLedger.characters,
          relationships: previousLedger.relationships,
          setupStatus: previousLedger.setupStatus,
          openQuestions: previousLedger.openQuestions,
        })}`
      : `This is Chapter 1 (no prior ledger).`,
    `PLANNED SETUPS TOUCHED IN DIRECTOR PLAN: ${JSON.stringify(scenePlan.setupsTouched ?? [])}`,
    `WRITTEN CHAPTER TEXT:\n${chapterText}`,
    `Return:`,
    `- "characterNames": ONLY actual personal names appearing in the chapter text (e.g., Tari, Bima, Pak Budi), spelled exactly as written. NEVER include generic role labels (such as Kasir, Driver, Penjual, Pelayan, Ibu Kos, Receptionist, or 前台), because role labels are real vocabulary the learner should be able to tap.`,
    `- "chapterSummary": ONE or TWO crisp ${meaningLanguageOf(deck)} sentences stating only concrete events and revelations that occurred in this chapter (used as the Chapter ${chapterNumber} chronicle entry and "Previously…" recap).`,
    `- "characters": current state of every major cast member AFTER this chapter ends — their "situation", "emotionalState", what facts they genuinely "knows", what false or incomplete things they "believesOrAssumes", and what they are "hiding" from others. Be rigorously accurate about who actually witnessed or heard what!`,
    `- "relationships": how key pairs stand right now and how this chapter shifted them.`,
    `- "setupStatus": current status ('unplanted' | 'planted' | 'paid_off') for every planned setup id.`,
    `- "openQuestions": unresolved story questions still active after this chapter.`,
    NATIVE_RULE(meaningLanguageOf(deck), 'every descriptive value (names stay as they are)'),
  ]
    .filter(Boolean)
    .join('\n')

  const out = await callGeminiJson<{
    characterNames: string[]
    chapterSummary: string
    characters: CharacterState[]
    relationships: NovelLedger['relationships']
    setupStatus: NovelLedger['setupStatus']
    openQuestions: string[]
  }>(prompt, LEDGER_SCHEMA, {
    tier: 'fast',
    effort: 'medium',
    label: 'ledger',
    budgetMs: CHUNK_BUDGET_MS,
    tries: CHUNK_TRIES,
    onMeta,
  })

  return {
    characterNames: out.characterNames ?? [],
    ledger: {
      chronicle: appendChronicle(previousLedger, out.chapterSummary ?? ''),
      characters: out.characters ?? [],
      relationships: out.relationships ?? [],
      setupStatus: out.setupStatus ?? [],
      openQuestions: out.openQuestions ?? [],
    },
  }
}

export interface GeneratedNovelChapter {
  title: string
  story: string
  characterNames: string[]
  scenePlan: ScenePlan
  ledger: NovelLedger
  updatedBlueprint: NovelBlueprint
  bible: StoryBible
}

/** Orchestrate the full 4-stage chapter generation pipeline:
 *  1. Direct chapter (English scene plan + optional future outline adjustment)
 *  2. Write target-language prose
 *  3. Optional top-up if materially short (< 85% of target)
 *  4. Vocabulary simplification + epistemic ledger update in parallel */
export async function generateNovelChapter(
  opts: {
    deck: Deck
    blueprint: NovelBlueprint
    chapterNumber: number
    lengthWords: number
    vocabLevel: VocabLevel
    register: StoryRegister
    previousChapter?: { title: string; story: string }
    previousLedger?: NovelLedger
    nudge?: string
    focusWords?: string[]
    recurWords?: string[]
    onDraft?: (draft: StoryDraft) => void | Promise<void>
    onProgress?: (steps: StoryStep[]) => void
  },
  trace?: Trace,
): Promise<GeneratedNovelChapter> {
  const {
    deck,
    blueprint,
    chapterNumber,
    lengthWords,
    vocabLevel,
    register,
    previousChapter,
    previousLedger,
    nudge,
    focusWords,
    recurWords,
    onDraft,
    onProgress,
  } = opts
  const langCode = langCodeFor(deck.language)
  const band = bandFor(vocabLevel)
  const format: StoryFormat = blueprint.format ?? 'prose'
  const effectiveReg: StoryRegister = format === 'script' && register === 'friend' ? 'casual' : register
  const { step } = trace ?? createTrace(onProgress)
  const optionalWords = selectOptionalWords({
    focusWords,
    recurWords,
    language: deck.language,
    register: effectiveReg,
  })

  const directed = await step(
    'direct',
    `Planning chapter ${chapterNumber}`,
    (onMeta) =>
      directChapter({
        blueprint,
        chapterNumber,
        lengthWords,
        register: effectiveReg,
        previousChapter,
        ledger: previousLedger,
        nudge,
        native: meaningLanguageOf(deck),
        onMeta,
      }),
    (d) => `${d.scenePlan.scenes.length} scenes · ${d.scenePlan.role}`,
  )
  const { scenePlan } = directed
  const updatedBlueprint = mergeBlueprintChapters(blueprint, chapterNumber, directed.updatedFutureChapters)

  let draft = await step(
    'write',
    `Writing Chapter ${chapterNumber}`,
    (onMeta) =>
      writeNovelChapter({
        deck,
        blueprint: updatedBlueprint,
        scenePlan,
        lengthWords,
        vocabLevel,
        register: effectiveReg,
        previousChapterStory: previousChapter?.story,
        optionalWords,
        onMeta,
      }),
    (d) => `${countWords(d.story, langCode)} of ${lengthWords} words`,
  )
  await onDraft?.(draft)

  for (let pass = 0; pass < MAX_EXTENSIONS; pass++) {
    const have = countWords(draft.story, langCode)
    if (have >= lengthWords * 0.85) break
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
            kind: 'story',
            ending: `Land cleanly on this planned closing beat: ${scenePlan.endingImageOrBeat}. No unrequested twist or cliffhanger.`,
            steer: nudge,
            register: effectiveReg,
            format,
            onMeta,
          }),
        (p) => `${countWords(p.story, langCode)} of ${lengthWords} words`,
      )
    } catch {
      // A failed top-up never drops a written chapter.
      break
    }
  }

  const written = draft.story
  const fallbackLedger: NovelLedger = previousLedger
    ? {
        ...previousLedger,
        chronicle: appendChronicle(previousLedger, `Chapter ${chapterNumber}: ${draft.title}.`),
      }
    : {
        chronicle: [`Chapter ${chapterNumber}: ${draft.title}.`],
        characters: [],
        relationships: [],
        setupStatus: updatedBlueprint.setups.map((s) => ({ id: s.id, status: 'unplanted' })),
        openQuestions: [],
      }

  const [story, ledgerResult] = await Promise.all([
    step(
      'simplify',
      'Making the words easier',
      (onMeta) =>
        simplifyStory({
          deck,
          story: written,
          band,
          kind: 'story',
          register: effectiveReg,
          format,
          keepWords: optionalWords,
          onMeta,
        }),
      (after) => `${swappedWords(written, after, langCode)} words swapped out`,
    ).catch(() => {
      console.warn('[novel] simplify failed — keeping chapter as written')
      return written
    }),
    step(
      'ledger',
      'Updating story memory',
      (onMeta) =>
        updateNovelLedger({
          deck,
          blueprint: updatedBlueprint,
          chapterNumber,
          chapterTitle: draft.title,
          chapterText: written,
          previousLedger,
          scenePlan,
          onMeta,
        }),
      (res) => `${res.ledger.chronicle.length} ch chronicled · ${res.ledger.openQuestions.length} open`,
    ).catch(() => {
      console.warn('[novel] ledger update failed — preserving previous ledger')
      return {
        characterNames: updatedBlueprint.cast.map((c) => c.name),
        ledger: fallbackLedger,
      }
    }),
  ])

  return {
    title: draft.title,
    story,
    characterNames: ledgerResult.characterNames,
    scenePlan,
    ledger: ledgerResult.ledger,
    updatedBlueprint,
    bible: ledgerToCompatBible(updatedBlueprint, ledgerResult.ledger),
  }
}
