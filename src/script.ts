/** Helpers for script-formatted stories and dialogues: `[Scene header]` lines
 *  and `Speaker: spoken line` turns, plus TTS text cleanup. */

const SCENE_HEADER_RE = /^\[[^\]\n]+\]$/
const SPEAKER_PREFIX_RE = /^\s*([^\n:：.!?。！？[\]()]{1,28})([:：])/

export interface SpeakerPrefix {
  speaker: string
  /** Character offset through the colon (`Name:` / `Name：`), excluding
   *  trailing whitespace, matching the paragraph's trimmed text. */
  prefixLen: number
}

/** True when a paragraph is a standalone bracketed scene header like
 *  `[Warung kopi dekat kos — sore]`. */
export function isSceneHeader(para: string): boolean {
  return SCENE_HEADER_RE.test(para.trim())
}

/** Parse a leading `Name:` or `Name：` speaker label from a paragraph, or
 *  return null when the paragraph is narration, a scene header, a URL, or a
 *  clock time like `10:30`. */
export function parseSpeakerPrefix(para: string): SpeakerPrefix | null {
  const m = para.match(SPEAKER_PREFIX_RE)
  if (!m) return null
  const speaker = m[1].trim()
  if (!speaker || /^\d+$/.test(speaker)) return null
  const sep = m[2]
  const rest = para.slice(m[0].length)
  if (sep === ':' && (rest.startsWith('//') || /^\d/.test(rest))) return null
  return { speaker, prefixLen: m[0].length }
}

/** Fallback detector for saved threads whose `blueprint.format` wasn't recorded:
 *  true when the text is structured predominantly as `[Scene]` / `Name:` turns. */
export function looksLikeScript(text: string): boolean {
  const paras = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
  if (paras.length === 0) return false
  let headers = 0
  let turns = 0
  let nonHeader = 0
  for (const p of paras) {
    if (isSceneHeader(p)) {
      headers++
    } else {
      nonHeader++
      if (parseSpeakerPrefix(p)) turns++
    }
  }
  if (nonHeader === 0) return false
  const hasEnoughTurns = turns >= 2 || (headers >= 1 && turns >= 1)
  return hasEnoughTurns && turns / nonHeader >= 0.5
}

/** What TTS should actually read aloud for one sentence: skips `[Scene]`
 *  headers and strips the leading `Name:` / `Name：` speaker prefix in script
 *  mode so playback sounds like natural conversation. */
export function spokenTextForSentence(sentence: string, isScript: boolean): string {
  const trimmed = sentence.trim()
  if (!trimmed || !isScript) return trimmed
  if (isSceneHeader(trimmed)) return ''
  const prefix = parseSpeakerPrefix(trimmed)
  if (!prefix) return trimmed
  return trimmed.slice(prefix.prefixLen).trim()
}

/** Stable palette index (0..paletteSize-1) for a speaker name so recurring
 *  speakers keep a consistent subtle label tint across turns and scenes. */
export function speakerColorIndex(speaker: string, paletteSize = 6): number {
  const key = speaker.trim().toLowerCase()
  let hash = 0
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0
  }
  return hash % paletteSize
}
