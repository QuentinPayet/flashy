/** Text utilities shared by the story reader and the deck list: word/sentence
 *  tokenization that also works for scripts written without spaces. */

/** Languages whose scripts don't separate words with spaces — these need
 *  Intl.Segmenter (or a lexicon-guided segmenter for Chinese) to find word
 *  boundaries (Thai, Chinese, Japanese, Khmer, Lao, Burmese). Korean uses
 *  spaces and is excluded. */
const SPACELESS_LANGS = new Set(['th', 'zh', 'ja', 'km', 'lo', 'my'])

export function isSpacelessLang(langCode: string | null): boolean {
  return !!langCode && SPACELESS_LANGS.has(langCode)
}

function needsSegmentation(langCode: string | null): boolean {
  return isSpacelessLang(langCode) && typeof Intl.Segmenter === 'function'
}

/** Lowercase and strip surrounding punctuation so tokens match glossary entries. */
export function defKey(token: string): string {
  return token
    .toLowerCase()
    // One apostrophe: a story writes don’t where its glossary writes don't.
    .replace(/[’ʼ]/g, "'")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
}

/** Normalize character names for lookup. Spaceless scripts keep each name whole
 *  ("小陈" stays "小陈", never "小" + "陈"); spaced scripts split multi-word
 *  names into individual parts ("Budi Santoso" → "budi", "santoso"). */
export function nameTokens(
  names: readonly string[] | undefined,
  langCode: string | null,
): Set<string> {
  const set = new Set<string>()
  for (const name of names ?? []) {
    if (isSpacelessLang(langCode)) {
      const k = defKey(name)
      if (k) set.add(k)
    } else {
      for (const part of tokenizeWords(name, langCode)) {
        const k = defKey(part)
        if (k) set.add(k)
      }
    }
  }
  return set
}

export interface WordLexicon {
  /** Normalized word → tier: 1 = deck, 2 = glossary, 3 = character name. */
  tiers: Map<string, 1 | 2 | 3>
  /** Optional static base dictionary of multi-char words (never copied). */
  base?: ReadonlySet<string>
  maxLen: number
}

const MAX_LEXICON_LEN = 12

export function buildLexicon(sources: {
  names?: Iterable<string>
  glossary?: Iterable<string>
  deck?: Iterable<string>
  base?: ReadonlySet<string> | null
}): WordLexicon {
  const tiers = new Map<string, 1 | 2 | 3>()
  const base = sources.base && sources.base.size > 0 ? sources.base : undefined
  let maxLen = base ? 6 : 1
  const addAll = (items: Iterable<string> | undefined, tier: 1 | 2 | 3) => {
    if (!items) return
    for (const raw of items) {
      const k = defKey(raw)
      if (!k || k.length > MAX_LEXICON_LEN) continue
      const prev = tiers.get(k)
      if (!prev || tier > prev) tiers.set(k, tier)
      if (k.length > maxLen) maxLen = k.length
    }
  }
  addAll(sources.deck, 1)
  addAll(sources.glossary, 2)
  addAll(sources.names, 3)
  return { tiers, base, maxLen }
}

const HAS_HAN = /\p{Script=Han}/u
const ASCII_ALNUM = /^[A-Za-z0-9]+$/
const IS_ASCII_ALNUM = /[A-Za-z0-9]/
const RUN_SPLIT = /([\p{L}\p{N}]+)/gu

let zhWordSegmenter: Intl.Segmenter | null | undefined

function getZhSegmenter(): Intl.Segmenter | null {
  if (zhWordSegmenter !== undefined) return zhWordSegmenter
  zhWordSegmenter =
    typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter('zh', { granularity: 'word' })
      : null
  return zhWordSegmenter
}

/** Segment a contiguous letter/digit run containing Han characters via dynamic
 *  programming over `lexicon` (plus multi-char `Intl.Segmenter` hints as fallback).
 *  Guarantees `segmentChineseRun(run, lexicon).join('') === run`. */
function segmentChineseRun(run: string, lexicon: WordLexicon): string[] {
  const n = run.length
  if (n <= 1) return n === 0 ? [] : [run]

  // Multi-char spans from Intl.Segmenter as fallback hints (Android's 1-char
  // fallback contributes nothing, while desktop/iOS helps on unseen words).
  const intlSpans = new Set<string>()
  const seg = getZhSegmenter()
  if (seg) {
    for (const s of seg.segment(run)) {
      if (s.segment.length >= 2) intlSpans.add(`${s.index}:${s.index + s.segment.length}`)
    }
  }

  const dp = new Array<number>(n + 1).fill(-Infinity)
  const prev = new Array<number>(n + 1).fill(-1)
  dp[0] = 0

  const maxSpan = Math.max(lexicon.maxLen, 6)

  for (let i = 0; i < n; i++) {
    if (dp[i] === -Infinity) continue

    // Always allow advancing by one Unicode code point so DP never stalls.
    const cp = run.codePointAt(i) ?? 0
    const charStep = cp > 0xffff ? 2 : 1

    const limit = Math.min(n, i + Math.max(maxSpan, charStep))
    for (let j = i + charStep; j <= limit; j++) {
      // Never split inside an astral surrogate pair.
      if (j < n && run.charCodeAt(j - 1) >= 0xd800 && run.charCodeAt(j - 1) <= 0xdbff) {
        continue
      }
      const sub = run.slice(i, j)
      const L = j - i
      const lower = sub.toLowerCase()
      const tier = lexicon.tiers.get(lower)

      let score = -Infinity
      if (tier === 3) {
        score = 18 * (L - 1) + 12
      } else if (tier === 2) {
        score = L >= 2 ? 14 * (L - 1) + 6 : 4
      } else if (tier === 1) {
        score = L >= 2 ? 12 * (L - 1) + 2 : 2
      } else if (L >= 2 && lexicon.base?.has(lower)) {
        score = 10 * (L - 1) + 2
      } else if (
        L >= 2 &&
        ASCII_ALNUM.test(sub) &&
        (i === 0 || !IS_ASCII_ALNUM.test(run[i - 1])) &&
        (j === n || !IS_ASCII_ALNUM.test(run[j]))
      ) {
        score = 10 * (L - 1) + 1
      } else if (L >= 2 && intlSpans.has(`${i}:${j}`)) {
        score = 6 * (L - 1) + 1
      } else if (L === charStep) {
        score = 0
      }

      if (score !== -Infinity && dp[i] + score > dp[j]) {
        dp[j] = dp[i] + score
        prev[j] = i
      }
    }

    // Handle maximal ASCII/digit spans longer than `maxSpan` (e.g. "WhatsApp账号").
    if (IS_ASCII_ALNUM.test(run[i]) && (i === 0 || !IS_ASCII_ALNUM.test(run[i - 1]))) {
      let asciiEnd = i + 1
      while (asciiEnd < n && IS_ASCII_ALNUM.test(run[asciiEnd])) asciiEnd++
      if (asciiEnd > limit) {
        const L = asciiEnd - i
        const score = 10 * (L - 1) + 1
        if (dp[i] + score > dp[asciiEnd]) {
          dp[asciiEnd] = dp[i] + score
          prev[asciiEnd] = i
        }
      }
    }
  }

  const out: string[] = []
  let cur = n
  while (cur > 0) {
    const p = prev[cur]
    if (p < 0) return [run]
    out.push(run.slice(p, cur))
    cur = p
  }
  out.reverse()
  return out
}

/** Split a chunk of text into word/whitespace/punctuation tokens that re-join
 *  into the original. Spaced scripts split on whitespace; spaceless scripts
 *  (Thai etc.) go through Intl.Segmenter's word boundaries; Chinese uses a
 *  lexicon-guided DP segmenter when a lexicon is provided. */
export function tokenizeWords(
  text: string,
  langCode: string | null,
  lexicon?: WordLexicon,
): string[] {
  if (langCode === 'zh' && lexicon && (lexicon.tiers.size > 0 || (lexicon.base?.size ?? 0) > 0)) {
    const out: string[] = []
    for (const part of text.split(RUN_SPLIT)) {
      if (!part) continue
      if (HAS_HAN.test(part)) out.push(...segmentChineseRun(part, lexicon))
      else out.push(part)
    }
    return out
  }
  if (!needsSegmentation(langCode)) {
    const parts = text.split(/(\s+)/)
    // English sets its dashes tight: "the door—it was open" is not one word.
    if (langCode !== 'en' || !text.includes('—')) return parts
    return parts.flatMap((p) => (/[^—]—|—[^—]/.test(p) ? p.split(/(—+)/).filter(Boolean) : [p]))
  }
  const seg = new Intl.Segmenter(langCode ?? undefined, { granularity: 'word' })
  return [...seg.segment(text)].map((s) => s.segment)
}

/** Split text into sentences whose pieces re-join into the original. Spaced
 *  scripts split on terminators (. ! ? …); spaceless scripts use
 *  Intl.Segmenter's sentence boundaries (Thai marks sentences with spaces,
 *  not full stops). */
export function splitSentences(text: string, langCode: string | null): string[] {
  if (needsSegmentation(langCode)) {
    const seg = new Intl.Segmenter(langCode ?? undefined, { granularity: 'sentence' })
    const parts = [...seg.segment(text)].map((s) => s.segment)
    if (parts.length > 0) return parts
  }
  const parts = text.match(/[^.!?…]+[.!?…]*\s*/gu) ?? (text.trim() ? [text] : [])
  return langCode === 'en' ? mergeFalseStops(parts) : parts
}

const TITLE_STOP = /(?:^|[\s“"'(])(?:Mr|Mrs|Ms|Dr|Prof|St|vs|etc|e\.g|i\.e)\.\s*$/

/** Put back together the sentences English full stops split by mistake: after
 *  a title (Mr. Collins), inside a number (3.50) and inside a.m. / p.m. */
function mergeFalseStops(parts: string[]): string[] {
  const out: string[] = []
  for (const part of parts) {
    const prev = out[out.length - 1]
    const joins =
      prev !== undefined &&
      (TITLE_STOP.test(prev) ||
        (/\d\.$/.test(prev) && /^\d/.test(part)) ||
        (/(?:^|[\s\d])[aApP]\.$/.test(prev) && /^[mM]\b/.test(part)) ||
        // "9 a.m. on Monday": a sentence never starts in lower case.
        (/[^.]\.\s+$/.test(prev) && /^[a-z]/.test(part)) ||
        (/\b[eEiI]\.$/.test(prev) && /^[geGE]\./.test(part)))
    if (joins) out[out.length - 1] = prev + part
    else out.push(part)
  }
  return out
}

/** Number of words in a text — segmentation-aware, so Thai/Chinese count words, not
 *  space-separated phrases. */
export function countWords(text: string, langCode: string | null, lexicon?: WordLexicon): number {
  let n = 0
  for (const tok of tokenizeWords(text, langCode, lexicon)) if (defKey(tok)) n++
  return n
}
