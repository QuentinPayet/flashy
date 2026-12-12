import { describe, expect, it } from 'vitest'
import type { Deck, NovelBlueprint, NovelLedger, ScenePlan } from './db'
import {
  NOVEL_MAX_OPTIONAL_WORDS,
  appendChronicle,
  buildArchitectPrompt,
  buildDirectorPrompt,
  buildNovelProsePrompt,
  mergeBlueprintChapters,
  selectOptionalWords,
  trimProseTail,
} from './novel'

const SAMPLE_DECK: Deck = {
  id: 1,
  name: 'Indonesian',
  language: 'Indonesian',
  createdAt: 1,
}

const SAMPLE_BLUEPRINT: NovelBlueprint = {
  bookTitle: 'Warung di Ujung Gang',
  blurb: 'Two siblings try to keep their late father’s corner warung afloat.',
  setting: 'A quiet residential alley in Yogyakarta',
  tone: 'Grounded family drama, wry warmth, no melodrama',
  centralQuestion: 'Can Raka and Sari save the warung without losing each other?',
  endingDestination: 'They reach an honest arrangement about the warung’s future.',
  totalChapters: 5,
  pov: 'third',
  cast: [
    {
      name: 'Raka',
      role: 'older brother',
      publicBio: 'A pragmatic mechanic who avoids family conflict.',
      want: 'Sell the warung lease to pay off debts',
      flawOrFear: 'Mistakes silence for strength',
      arc: 'Learns to listen to Sari',
      voice: 'Casual, clipped sentences; uses aku/kamu with Sari, saya with Pak RT, drops kok and sih sparingly',
      backstory: 'Left Yogyakarta for Surabaya five years ago.',
    },
    {
      name: 'Sari',
      role: 'younger sister',
      publicBio: 'Ran the warung kitchen alongside her father.',
      want: 'Keep the warung open for six more months',
      flawOrFear: 'Takes everything on herself rather than ask for help',
      arc: 'Admits what she cannot carry alone',
      voice: 'Warm, quick, practical Javanese-Indonesian; calls Raka Mas, uses nggak, udah, aja',
      backstory: 'Stayed behind to nurse their father.',
    },
  ],
  setups: [
    {
      id: 'ledger-book',
      detail: 'A grease-stained blue notebook hidden under the rice cooker',
      plantChapter: 1,
      payoffChapter: 4,
      meaning: 'Shows who secretly lent their father money',
    },
  ],
  chapters: [
    { number: 1, role: 'grounding', intention: 'Establish the warung after the funeral.', endingFeel: 'quiet evening count', focusCharacters: ['Raka', 'Sari'] },
    { number: 2, role: 'complication', intention: 'A supplier demands back payment.', endingFeel: 'unresolved conversation', focusCharacters: ['Sari'] },
    { number: 3, role: 'quiet_character', intention: 'Rainy afternoon sorting old boxes.', endingFeel: 'shared meal', focusCharacters: ['Raka', 'Sari'] },
    { number: 4, role: 'escalation', intention: 'The blue notebook surfaces.', endingFeel: 'sharp realization', focusCharacters: ['Raka', 'Sari'] },
    { number: 5, role: 'resolution', intention: 'They decide what to do together.', endingFeel: 'final closure', focusCharacters: ['Raka', 'Sari'] },
  ],
}

describe('selectOptionalWords', () => {
  it('prioritizes focus words then recur words, deduplicates, and caps at 8', () => {
    const out = selectOptionalWords({
      focusWords: ['dapur', 'hutang', 'Dapur', 'warung', 'piring'],
      recurWords: ['hujan', 'kopi', 'meja', 'warung', 'pagi', 'malam', 'uang'],
      language: 'Indonesian',
      register: 'casual',
    })
    expect(out).toHaveLength(NOVEL_MAX_OPTIONAL_WORDS)
    expect(out).toEqual(['dapur', 'hutang', 'warung', 'piring', 'hujan', 'kopi', 'meja', 'pagi'])
  })

  it('filters out words unsuitable for casual Indonesian', () => {
    const out = selectOptionalWords({
      focusWords: ['tersebut', 'tidak', 'saya', 'dapur'],
      recurWords: ['sudah', 'kopi'],
      language: 'Indonesian',
      register: 'casual',
    })
    expect(out).toEqual(['dapur', 'kopi'])
  })
})

describe('mergeBlueprintChapters', () => {
  it('updates only future chapters beyond currentChapter and preserves past chapters', () => {
    const updated = mergeBlueprintChapters(SAMPLE_BLUEPRINT, 2, [
      { number: 1, role: 'climax', intention: 'Should be ignored', endingFeel: 'ignored', focusCharacters: ['Raka'] },
      { number: 2, role: 'climax', intention: 'Also ignored', endingFeel: 'ignored', focusCharacters: ['Sari'] },
      { number: 4, role: 'aftermath', intention: 'Revised Ch 4 intention', endingFeel: 'quiet beat', focusCharacters: ['Sari'] },
      { number: 9, role: 'resolution', intention: 'Out of bounds', endingFeel: 'ignored', focusCharacters: [] },
    ])
    expect(updated.chapters[0]).toEqual(SAMPLE_BLUEPRINT.chapters[0])
    expect(updated.chapters[1]).toEqual(SAMPLE_BLUEPRINT.chapters[1])
    expect(updated.chapters[3].role).toBe('aftermath')
    expect(updated.chapters[3].intention).toBe('Revised Ch 4 intention')
    expect(updated.chapters).toHaveLength(5)
  })
})

describe('appendChronicle', () => {
  it('starts a chronicle when previous ledger is undefined and preserves prior entries', () => {
    const first = appendChronicle(undefined, 'Raka arrived at the warung.')
    expect(first).toEqual(['Raka arrived at the warung.'])

    const ledger: NovelLedger = {
      chronicle: first,
      characters: [],
      relationships: [],
      setupStatus: [],
      openQuestions: [],
    }
    const second = appendChronicle(ledger, '  Sari hid the supplier bill.  ')
    expect(second).toEqual(['Raka arrived at the warung.', 'Sari hid the supplier bill.'])
    expect(ledger.chronicle).toEqual(['Raka arrived at the warung.'])
  })
})

describe('trimProseTail', () => {
  it('keeps at most the requested trailing paragraphs', () => {
    const text = 'Para 1.\n\nPara 2.\n\nPara 3.\n\nPara 4.'
    expect(trimProseTail(text, 2)).toBe('Para 3.\n\nPara 4.')
    expect(trimProseTail('One.\n\nTwo.', 3)).toBe('One.\n\nTwo.')
  })
})

describe('buildNovelProsePrompt', () => {
  const scenePlan: ScenePlan = {
    chapterNumber: 1,
    role: 'grounding',
    scenes: [
      {
        setting: 'Warung kitchen at dusk',
        present: ['Raka', 'Sari'],
        characterPositions: [
          {
            name: 'Raka',
            sceneGoal: 'Ask about the monthly rent',
            epistemicLimit: 'Does not know Sari already used her own savings this week',
          },
        ],
        action: 'Raka counts the empty chairs while Sari cleans the stove.',
        shift: 'Raka realizes the silence is not hostility, just exhaustion.',
      },
    ],
    endingImageOrBeat: 'Sari turns off the bare bulb over the counter.',
  }

  it('includes character voices, epistemic limits, scene beats, and soft optional words', () => {
    const prompt = buildNovelProsePrompt({
      deck: SAMPLE_DECK,
      blueprint: SAMPLE_BLUEPRINT,
      scenePlan,
      lengthWords: 350,
      vocabLevel: 3,
      register: 'casual',
      optionalWords: ['dapur', 'kopi'],
    })
    expect(prompt).toContain('CHARACTER VOICES')
    expect(prompt).toContain(SAMPLE_BLUEPRINT.cast[0].voice)
    expect(prompt).toContain('DOES NOT KNOW / ASSUMES: Does not know Sari already used her own savings this week')
    expect(prompt).toContain('Sari turns off the bare bulb over the counter.')
    expect(prompt).toContain('Optional words the reader is studying — weave a few in ONLY where they fit')
    expect(prompt).toContain('dapur, kopi')
  })

  it('enforces first-person narrator constraint for friend register and omits optional words when empty', () => {
    const friendBlueprint: NovelBlueprint = {
      ...SAMPLE_BLUEPRINT,
      pov: 'first',
      narratorName: 'Sari',
    }
    const prompt = buildNovelProsePrompt({
      deck: SAMPLE_DECK,
      blueprint: friendBlueprint,
      scenePlan,
      lengthWords: 350,
      vocabLevel: 2,
      register: 'friend',
      optionalWords: [],
    })
    expect(prompt).toContain('First-person, narrated by Sari (telling it out loud to a friend)')
    expect(prompt).not.toContain('Optional words the reader is studying')
  })
})

describe('buildArchitectPrompt & buildDirectorPrompt', () => {
  it('includes chapter count and spoiler-free public field rules in architect prompt', () => {
    const prompt = buildArchitectPrompt({
      deck: SAMPLE_DECK,
      topic: 'two siblings inherit a warung',
      totalChapters: 5,
      lengthWords: 2000,
      register: 'casual',
    })
    expect(prompt).toContain('5-chapter novel')
    expect(prompt).toContain('~2000 words each')
    expect(prompt).toContain('SPOILER-FREE PUBLIC FIELDS')
  })

  it('scales director scene budget to 4 to 6 scenes for 2000-word chapters and checks prop continuity', () => {
    const { prompt, planned } = buildDirectorPrompt({
      blueprint: SAMPLE_BLUEPRINT,
      chapterNumber: 2,
      lengthWords: 2000,
      register: 'casual',
    })
    expect(planned.number).toBe(2)
    expect(prompt).toContain('4 to 6 full, unhurried scenes')
    expect(prompt).toContain('PROP & DETAIL CONTINUITY')
  })
})
