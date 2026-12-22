/** Saying things in simple mode: always one voice at a time, and always the
 *  latest thing asked for. Only English is ever said; French is for reading. */

import { loadVoices, preferredVoice, speak, speechSupported, stopSpeaking, voicesFor } from '../speech'

let run = 0

export function hush() {
  run++
  if (speechSupported) stopSpeaking()
}

export interface Say {
  text: string
  rate?: number
  /** Told how far into the text the voice is, where the browser reports it. */
  onChar?: (i: number) => void
  /** Called just before this part is said. */
  before?: () => void
}

/** Say these one after another. Resolves true if it got to the end, false if
 *  something else was asked for meanwhile. */
export async function say(...parts: Say[]): Promise<boolean> {
  hush()
  const my = run
  if (!speechSupported) return true
  const voices = await loadVoices()
  for (const p of parts) {
    if (run !== my) return false
    p.before?.()
    await speak(p.text, {
      voice: preferredVoice(voices, 'en'),
      lang: 'en-GB',
      rate: p.rate ?? 1,
      onChar: (i) => run === my && p.onChar?.(i),
    })
  }
  return run === my
}

/** h, o, u, s, e — by name, one at a time, then the word. */
export function spellAloud(word: string, rate: number, onLetter?: (i: number) => void): Promise<boolean> {
  const letters: Say[] = [...word].flatMap((ch, i) =>
    /[a-z]/i.test(ch)
      ? [{ text: ch.toUpperCase(), rate, before: () => onLetter?.(i) }]
      : [],
  )
  return say(...letters, { text: word, rate, before: () => onLetter?.(-1) })
}

export async function hasEnglishVoice(): Promise<boolean> {
  return speechSupported && voicesFor(await loadVoices(), 'en').length > 0
}
