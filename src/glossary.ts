/** Which words of a saved story still need the network.
 *
 *  Tapping a word is answered from three offline sources, in order: the story's
 *  own glossary, a deck card for the word itself, and a deck card for one of its
 *  morphological roots. Anything none of them covers falls through to an AI
 *  lookup — fine at a desk, useless on a plane. This is that gap, computed
 *  ahead of time so it can be filled while there is still a connection. */

import type { Card, SavedStory } from './db'
import { rootCandidates } from './lemma'
import { buildLexicon, defKey, splitSentences, tokenizeWords } from './text'
import { getZhBaseWords } from './zhLexicon'

export interface MissingWord {
  /** Surface form as it appears in the story, punctuation stripped. */
  word: string
  key: string
  /** The sentence it was first met in, so the sense can be pinned down. */
  sentence?: string
}

const ASCII_NUM_RE =
  /^(?:第|no\.?|ke-?|rp|rmb|cny|usd|idr)?\d[\d.,:/\-–]*(?:%|℃|°|rb|ribu|jt|juta|k|m|km|cm|mm|kg|g|mg|ml|l|h|hr|hrs|min|mins|s|sec|x|st|nd|rd|th|am|pm)?$/u

const ZH_UNIT_GROUP =
  '(?:块钱|分钟|小时|点半|点钟|公里|厘米|公斤|毫升|个月|号楼|路车|块|元|毛|角|分|秒|点|天|日|号|月|年|周|岁|楼|层|排|座|路|米|斤|克|升|个|次|遍|趟|场|位|名|张|本|件|条|杯|碗|瓶|盘|份|套|双|只|台|辆|家|间|把|颗|粒|片|袋|盒|包|箱|支|根|段|句|页|章|集|季|度|折|倍|万|千|百|亿)'

const DIGIT_ZH_UNIT_RE = new RegExp(
  `^(?:第)?\\d[\\d.,:/\\-–]*(?:个)?${ZH_UNIT_GROUP}$`,
  'u',
)

const ZH_NUM_ONLY_RE =
  /^第?[零〇一二两三四五六七八九十百千万亿廿卅]+$/u

const ZH_FRACTION_RE =
  /^(?:百分之[零〇一二两三四五六七八九十百千万亿廿卅几]+|[零〇一二两三四五六七八九十百千万亿廿卅]+分之[零〇一二两三四五六七八九十百千万亿廿卅]+)$/u

const ZH_APPROX_RE =
  /^(?:十几|几十|几百|几千|几万|一两|两三|三四|四五|五六|六七|七八|八九)$/u

const ZH_NUM_UNIT_RE = new RegExp(
  `^(?:第?[零〇一二两三四五六七八九十百千万亿廿卅]+|几|半)(?:个)?${ZH_UNIT_GROUP}$`,
  'u',
)

/** Common Chinese words/idioms built with numeral characters that ARE real
 *  vocabulary and should still be highlighted & definable. */
const NON_NUMERIC_ZH = new Set([
  '一下',
  '一下子',
  '一点',
  '一点儿',
  '十分',
  '一块',
  '一块儿',
  '一般',
  '一定',
  '一直',
  '一样',
  '一起',
  '一共',
  '一切',
  '万一',
  '千万',
  '万分',
  '一会',
  '一会儿',
  '一边',
  '一早',
  '一面',
  '一生',
  '一辈子',
  '二手',
  '三角',
  '十字',
  '半',
  '半天',
])

/** True for bare numerals, dates/times/prices/quantities (e.g. "20", "50块",
 *  "20分钟", "Rp50000", "两百", "第一", "两点") that should not be flagged orange
 *  as new vocabulary. Preserves real words/idioms like "一般", "十分", "一点". */
export function isNumericToken(key: string, _langCode?: string | null): boolean {
  if (!key) return true
  if (!/\p{L}/u.test(key)) return true
  const k = key.trim().toLowerCase()
  if (!k) return true
  if (NON_NUMERIC_ZH.has(k)) return false
  if (ASCII_NUM_RE.test(k)) return true
  if (DIGIT_ZH_UNIT_RE.test(k)) return true
  if (ZH_NUM_ONLY_RE.test(k) || ZH_FRACTION_RE.test(k) || ZH_APPROX_RE.test(k)) return true
  if (ZH_NUM_UNIT_RE.test(k)) return true
  return false
}

/** Words with no letters at all, or pure numeric/quantity expressions, do not
 *  count as new vocabulary to highlight or fetch ahead of time. */
export function definable(key: string, langCode?: string | null): boolean {
  return /\p{L}/u.test(key) && !isNumericToken(key, langCode)
}

const strip = (token: string) => token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')

/** Every distinct word of the story that would need an on-demand lookup,
 *  in first-appearance order. */
export function missingDefinitions(
  story: SavedStory,
  cards: Card[],
  langCode: string | null,
): MissingWord[] {
  const covered = new Set<string>()
  for (const c of cards) covered.add(defKey(c.word))
  const deckKeys = new Set(covered)
  for (const g of story.glossary ?? []) covered.add(defKey(g.word))

  const lexicon =
    langCode === 'zh'
      ? buildLexicon({
          names: story.characterNames,
          glossary: (story.glossary ?? []).map((g) => g.word),
          deck: cards.map((c) => c.word),
          base: getZhBaseWords(),
        })
      : undefined

  const out: MissingWord[] = []
  const seen = new Set<string>()
  for (const sentence of splitSentences(story.story, langCode)) {
    for (const token of tokenizeWords(sentence, langCode, lexicon)) {
      const key = defKey(token)
      if (!key || seen.has(key) || !definable(key, langCode)) continue
      seen.add(key)
      if (covered.has(key)) continue
      // An inflected form of a card the learner already owns resolves offline.
      if (rootCandidates(key, langCode).some((c) => deckKeys.has(c))) continue
      out.push({ word: strip(token), key, sentence })
    }
  }
  return out
}
