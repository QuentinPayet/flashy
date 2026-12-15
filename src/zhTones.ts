export type ZhTone = 1 | 2 | 3 | 4 | 5
export type ZhToneResolver = (sentence: string) => (ZhTone | null)[]

const HAN_CHAR = /\p{Script=Han}/u

let cached: ZhToneResolver | null = null
let loading: Promise<ZhToneResolver> | null = null

/** Synchronously return the Chinese tone resolver once loaded, or null before it arrives. */
export function getZhToneResolver(): ZhToneResolver | null {
  return cached
}

/** Lazy-load pinyin-pro and build the 3-layer offline tone resolver for Chinese sentences. */
export function loadZhToneResolver(): Promise<ZhToneResolver> {
  if (cached) return Promise.resolve(cached)
  if (!loading) {
    loading = import('pinyin-pro')
      .then(({ pinyin }) => {
        const resolver: ZhToneResolver = (sentence: string) => {
          const chars = Array.from(sentence)
          if (chars.length === 0 || !HAN_CHAR.test(sentence)) {
            return chars.map(() => null)
          }
          const raw = pinyin(sentence, {
            type: 'array',
            pattern: 'num',
            toneSandhi: { yi: true, bu: true, thirdTone: true },
          })
          const base: (ZhTone | null)[] = chars.map((ch, i) => {
            if (!HAN_CHAR.test(ch)) return null
            const t = Number(raw[i])
            if (t >= 1 && t <= 4) return t as ZhTone
            if (t === 0) return 5
            return null
          })
          return applySpokenRules(sentence, base)
        }
        cached = resolver
        return resolver
      })
      .catch(() => (sentence: string) => Array.from(sentence).map(() => null))
  }
  return loading
}

// ------------------------------------------------------------------ Layer 2: spoken 口语 rules

const MODAL_DE_BEFORE_VERB =
  /^(?:(我|你|他|她|它|咱|这|那|就|也|还|都|非|总|要|咱们|我们|你们|他们|大家|肯定|一定|迟早|可能|应该|估计|大概|还是|恐怕|怕是|今天|明天|待会|必须|最好|只好|干脆|反正|一会儿|[，。！？、：；“”"'（）()\s])(得)(?=(?:去|来|先|等|看|买|找|办|花|给|问|说|做|吃|住|走|跑|回|交|补|重|换|改|试|再|多|早|晚|从|把|跟|和|让|叫|被|拿|带|用|坐|打|开|写|读|学|练|排|挂|查|审|签|付|退|一|两|三|半|几)))/

const DEGREE_DE_ADVERB =
  '(?:很|太|挺|真|蛮|超|非常|特别|不错|厉害|清楚|明白|要命|不行|不得了|快|慢|好|坏|多|少|对|准|稳|顺|早|晚|像|一样|越|更|最|有点|一点)'

const SUBJECT_BEFORE_DE = new Set([
  '我',
  '你',
  '他',
  '她',
  '它',
  '咱',
  '这',
  '那',
  '就',
  '也',
  '还',
  '都',
  '非',
  '总',
  '要',
])

const PHRASE_RULES: [RegExp, ZhTone[]][] = [
  [/长得/g, [3, 5]],
  [/干嘛/g, [4, 2]],
  [/干活/g, [4, 2]],
  [/干啥/g, [4, 2]],
  [/倒霉/g, [3, 2]],
  [/倒出来/g, [4, 1, 2]],
  [/倒水/g, [4, 3]],
  [/倒茶/g, [4, 2]],
  [/倒是/g, [4, 4]],
  [/有空/g, [3, 4]],
  [/没空/g, [2, 4]],
  [/空位/g, [4, 4]],
  [/抽空/g, [1, 4]],
  [/空着/g, [4, 5]],
  [/开小差/g, [1, 3, 1]],
  [/出差/g, [1, 1]],
  [/重复/g, [2, 4]],
  [/重新/g, [2, 1]],
  [/重来/g, [2, 2]],
  [/好奇/g, [4, 2]],
  [/爱好/g, [4, 4]],
]

const NEUTRAL_DE_WORDS = /(?:记得|觉得|懂得|舍得|值得|懒得|怪不得|恨不得|来得及|看得出|听得懂|吃得消)/g
const POTENTIAL_LIAO = /(?:受不了|受得了|少不了|免不了|忘不了|用不了|等不了|走不了|去不了|来不了|来得了|看不了|吃不了|买不了|办不了)/g
const ASPECT_ZHE = /(?:看着|拿着|坐着|站着|等着|听着|笑着|忙着|开着|关着|穿着|带着|留着|摆着|写着|挂着|躺着|走着|跑着|背着)/g
const ADVERB_DE_MARKER = /(?:慢慢|好好|认真|悄悄|轻轻|高兴|仔细|耐心|静静|早早|稳稳)地/g

/** Map each UTF-16 code unit offset to its Unicode code point index in `chars`. */
function utf16ToCodePointMap(chars: string[]): number[] {
  const map: number[] = []
  for (let cp = 0; cp < chars.length; cp++) {
    for (let k = 0; k < chars[cp].length; k++) map.push(cp)
  }
  return map
}

function setThirdToneWithSandhi(chars: string[], out: (ZhTone | null)[], idx: number) {
  out[idx] = 3
  // Previous Han character in the sentence: if it is tone 3, spoke-sandhi makes it tone 2.
  for (let p = idx - 1; p >= 0; p--) {
    if (!HAN_CHAR.test(chars[p])) break
    if (out[p] === 3) out[p] = 2
    break
  }
  // Next Han character in the sentence: if it is tone 3, current becomes tone 2.
  for (let n = idx + 1; n < chars.length; n++) {
    if (!HAN_CHAR.test(chars[n])) break
    if (out[n] === 3) out[idx] = 2
    break
  }
}

/** Layer 2: fix common spoken Mandarin polyphones & grammatical tones missed by dictionary lookups. */
export function applySpokenRules(sentence: string, baseTones: (ZhTone | null)[]): (ZhTone | null)[] {
  const chars = Array.from(sentence)
  if (chars.length !== baseTones.length) return baseTones
  const out = [...baseTones]
  const u2c = utf16ToCodePointMap(chars)
  const thirdSetIndices: number[] = []

  const setRange = (utf16Start: number, tones: ZhTone[]) => {
    let u = utf16Start
    for (const t of tones) {
      const cp = u2c[u]
      if (cp !== undefined) {
        out[cp] = t
        if (t === 3) thirdSetIndices.push(cp)
        u += chars[cp].length
      }
    }
  }

  for (const [re, tones] of PHRASE_RULES) {
    re.lastIndex = 0
    for (const m of sentence.matchAll(re)) {
      if (m.index !== undefined) setRange(m.index, tones)
    }
  }

  // 东西 -> [1, 5] when not part of 东南西北
  const dongxiRe = /东西/g
  const dirChars = new Set(['东', '南', '西', '北'])
  for (const m of sentence.matchAll(dongxiRe)) {
    if (m.index === undefined) continue
    const cp = u2c[m.index]
    const prev = cp > 0 ? chars[cp - 1] : ''
    const next = cp + 2 < chars.length ? chars[cp + 2] : ''
    if (!dirChars.has(prev) && next !== '南' && next !== '北') {
      out[cp] = 1
      out[cp + 1] = 5
    }
  }

  // Verbs ending in neutral 得 / 着 / 地
  for (const m of sentence.matchAll(NEUTRAL_DE_WORDS)) {
    if (m.index === undefined) continue
    const cp = u2c[m.index]
    const deOffset = m[0].indexOf('得')
    if (deOffset >= 0) out[cp + deOffset] = 5
  }
  for (const m of sentence.matchAll(ASPECT_ZHE)) {
    if (m.index === undefined) continue
    const cp = u2c[m.index]
    out[cp + Array.from(m[0]).length - 1] = 5
  }
  for (const m of sentence.matchAll(ADVERB_DE_MARKER)) {
    if (m.index === undefined) continue
    const cp = u2c[m.index]
    out[cp + Array.from(m[0]).length - 1] = 5
  }

  // Potential complements ending in 了 (liǎo = 3)
  for (const m of sentence.matchAll(POTENTIAL_LIAO)) {
    if (m.index === undefined) continue
    const cp = u2c[m.index]
    const liaoIdx = cp + Array.from(m[0]).length - 1
    out[liaoIdx] = 3
    thirdSetIndices.push(liaoIdx)
  }

  // 一只 / 两只 / 几只 / 这只 / 那只 -> 只 = 1 (keep 一's sandhi)
  const zhiRe = /[一两几这那每半]只/g
  for (const m of sentence.matchAll(zhiRe)) {
    if (m.index === undefined) continue
    const cp = u2c[m.index]
    out[cp + 1] = 1
  }

  // Degree complement 得 (e.g. 跑得很快, 说得对)
  const degreeRe = new RegExp(`([\\p{Script=Han}])(得)(?=${DEGREE_DE_ADVERB})`, 'gu')
  for (const m of sentence.matchAll(degreeRe)) {
    if (m.index === undefined) continue
    const prevCh = m[1]
    if (!SUBJECT_BEFORE_DE.has(prevCh)) {
      const deCp = u2c[m.index + prevCh.length]
      // Do not overwrite 长得 which was set to [3, 5] anyway (still 5!)
      out[deCp] = 5
    }
  }

  // Modal 得 (děi = 3), checked position-by-position across the sentence
  for (let i = 0, u = 0; i < chars.length; u += chars[i].length, i++) {
    if (chars[i] !== '得') continue
    if (i === 0) {
      if (MODAL_DE_BEFORE_VERB.test(` ${sentence.slice(u)}`)) {
        thirdSetIndices.push(i)
        out[i] = 3
      }
      continue
    }
    // Slice back up to 3 code points for prefix match
    const startCp = Math.max(0, i - 3)
    for (let pLen = i - startCp; pLen >= 1; pLen--) {
      const sliceStart = u - chars.slice(i - pLen, i).reduce((s, c) => s + c.length, 0)
      if (MODAL_DE_BEFORE_VERB.test(sentence.slice(sliceStart))) {
        thirdSetIndices.push(i)
        out[i] = 3
        break
      }
    }
  }

  // Re-apply immediate 3rd-tone sandhi around characters whose tone became 3
  for (const idx of thirdSetIndices) {
    if (out[idx] === 3) setThirdToneWithSandhi(chars, out, idx)
  }

  return out
}

// ------------------------------------------------------------------ Layer 3: glossary roman override

const TONE_VOWEL_MAP: Record<string, [string, 1 | 2 | 3 | 4]> = {
  ā: ['a', 1],
  á: ['a', 2],
  ǎ: ['a', 3],
  à: ['a', 4],
  ē: ['e', 1],
  é: ['e', 2],
  ě: ['e', 3],
  è: ['e', 4],
  ī: ['i', 1],
  í: ['i', 2],
  ǐ: ['i', 3],
  ì: ['i', 4],
  ō: ['o', 1],
  ó: ['o', 2],
  ǒ: ['o', 3],
  ò: ['o', 4],
  ū: ['u', 1],
  ú: ['u', 2],
  ǔ: ['u', 3],
  ù: ['u', 4],
  ǖ: ['ü', 1],
  ǘ: ['ü', 2],
  ǚ: ['ü', 3],
  ǜ: ['ü', 4],
}

// Valid Mandarin pinyin syllable pattern (initial + nucleus + optional n/ng/r coda)
const SYLLABLE_CORE =
  '(?:zh|ch|sh|[bpmfdtnlgkhjqxrzcsyw])?(?:iang|uang|ueng|iong|iao|ian|uan|üan|uai|ang|eng|ing|ong|ia|ie|iu|io|in|ua|uo|ui|un|ue|üe|an|en|ai|ei|ao|ou|er|a|o|e|i|u|ü)'
const FULL_SYLLABLE_RE = new RegExp(`^${SYLLABLE_CORE}$`)

/** Segment a spaceless run of lowercase ASCII+ü pinyin into individual syllables. */
function segmentPinyinRun(plain: string, markTones: (1 | 2 | 3 | 4 | null)[]): ZhTone[] | null {
  const n = plain.length
  if (n === 0) return []
  const memo = new Map<number, ZhTone[] | null>()

  function solve(pos: number): ZhTone[] | null {
    if (pos === n) return []
    const hit = memo.get(pos)
    if (hit !== undefined) return hit

    // Try longer syllables first, preferring splits that leave a valid remainder
    const candidates: number[] = []
    for (let end = Math.min(n, pos + 6); end > pos; end--) {
      const sub = plain.slice(pos, end)
      if (FULL_SYLLABLE_RE.test(sub)) {
        candidates.push(end)
      }
    }
    // Prefer full-length longest match first
    for (const end of candidates) {
      const rest = solve(end)
      if (rest !== null) {
        let tone: ZhTone = 5
        for (let k = pos; k < end; k++) {
          const mt = markTones[k]
          if (mt !== null) {
            tone = mt
            break
          }
        }
        const res = [tone, ...rest]
        memo.set(pos, res)
        return res
      }
    }

    memo.set(pos, null)
    return null
  }

  return solve(0)
}

/** Extract exact per-character tones from a tone-marked pinyin string when syllable
 *  count matches `expectedCount`. Handles spaced ("fú wù yuán") and concatenated ("zhǎngde"). */
export function extractTonesFromPinyin(roman: string, expectedCount: number): ZhTone[] | null {
  const trimmed = roman.trim().toLowerCase()
  if (!trimmed || expectedCount <= 0) return null

  const parts = trimmed.split(/[\s'’\-·.,!?，。！？/()]+/).filter(Boolean)
  if (parts.length === 0) return null

  const tones: ZhTone[] = []
  for (const part of parts) {
    let plain = ''
    const marks: (1 | 2 | 3 | 4 | null)[] = []
    for (const ch of part.normalize('NFC')) {
      const mapped = TONE_VOWEL_MAP[ch]
      if (mapped) {
        plain += mapped[0]
        marks.push(mapped[1])
      } else if (ch === 'v') {
        plain += 'ü'
        marks.push(null)
      } else if ((ch >= 'a' && ch <= 'z') || ch === 'ü') {
        plain += ch
        marks.push(null)
      }
    }
    if (!plain) continue
    const segs = segmentPinyinRun(plain, marks)
    if (!segs) return null
    tones.push(...segs)
  }

  return tones.length === expectedCount ? tones : null
}

/** Override sentence-level tones using an explicit contextual glossary `roman`,
 *  while preserving natural spoken tone sandhi on 不, 一, and 3rd-tone pairs. */
export function applyGlossaryTones(
  chars: string[],
  baseTones: (ZhTone | null)[],
  glossaryRoman: string | undefined,
  nextHanTone?: ZhTone | null,
): (ZhTone | null)[] {
  if (!glossaryRoman?.trim() || chars.length !== baseTones.length) return baseTones
  const hanIndices: number[] = []
  for (let i = 0; i < chars.length; i++) {
    if (HAN_CHAR.test(chars[i])) hanIndices.push(i)
  }
  if (hanIndices.length === 0) return baseTones

  const extracted = extractTonesFromPinyin(glossaryRoman, hanIndices.length)
  if (!extracted) return baseTones

  const out = [...baseTones]
  for (let k = 0; k < hanIndices.length; k++) {
    const idx = hanIndices[k]
    const ch = chars[idx]
    const cur = out[idx]
    const cand = extracted[k]

    if (ch === '不' && cur === 2 && cand === 4) continue
    if (ch === '一' && (cur === 2 || cur === 4) && cand === 1) continue
    const rightTone =
      k + 1 < hanIndices.length ? (out[hanIndices[k + 1]] ?? null) : (nextHanTone ?? null)
    if (cand === 3 && cur === 2 && rightTone === 3) continue

    out[idx] = cand
  }
  return out
}
