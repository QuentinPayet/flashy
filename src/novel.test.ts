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
  it('includes chapter count, vibe guidance, dramatic irony, Indonesian texture, and spoiler-free rules', () => {
    const prompt = buildArchitectPrompt({
      deck: SAMPLE_DECK,
      topic: 'two siblings inherit a warung',
      totalChapters: 5,
      lengthWords: 2000,
      register: 'casual',
      vibe: 'mystery',
      format: 'prose',
    })
    expect(prompt).toContain('5-chapter novel')
    expect(prompt).toContain('~2000 words each')
    expect(prompt).toContain('VIBE — Mystery')
    expect(prompt).toContain('DRAMATIC IRONY')
    expect(prompt).toContain('INDONESIAN CULTURAL TEXTURE')
    expect(prompt).toContain('SPOILER-FREE PUBLIC FIELDS')
  })

  it('includes guidance and honors vibe intensity for erotica, violent, supernatural, and historical vibes', () => {
    const vibeCases = [
      ['erotica', 'VIBE — Erotica', true],
      ['violent', 'VIBE — Violent', true],
      ['supernatural', 'VIBE — Supernatural', true],
      ['historical', 'VIBE — Historical', false],
    ] as const

    for (const [vibe, expectedGuidance, intenseVibe] of vibeCases) {
      const prompt = buildArchitectPrompt({
        deck: SAMPLE_DECK,
        topic: 'night market encounter',
        totalChapters: 4,
        lengthWords: 2000,
        register: 'casual',
        vibe,
        format: 'prose',
      })
      expect(prompt).toContain(expectedGuidance)
      if (intenseVibe) {
        expect(prompt).toContain(`matching the chosen "${vibe}" vibe`)
        expect(prompt).not.toContain('keep the stakes grounded in ordinary human life')
      } else {
        expect(prompt).toContain('keep the stakes grounded in ordinary human life')
      }
    }
  })

  it('scales director scene budget to 4 to 6 scenes for 2000-word chapters and checks subtext + prop continuity', () => {
    const { prompt, planned } = buildDirectorPrompt({
      blueprint: SAMPLE_BLUEPRINT,
      chapterNumber: 2,
      lengthWords: 2000,
      register: 'casual',
    })
    expect(planned.number).toBe(2)
    expect(prompt).toContain('4 to 6 full, unhurried scenes')
    expect(prompt).toContain('SUBTEXT & MICRO-HOOKS')
    expect(prompt).toContain('PROP & DETAIL CONTINUITY')
  })

  it('includes Indonesian cultural/chat texture guidance in prose prompt', () => {
    const scenePlan: ScenePlan = {
      chapterNumber: 1,
      role: 'grounding',
      scenes: [
        {
          setting: 'Warung',
          present: ['Raka'],
          characterPositions: [{ name: 'Raka', sceneGoal: 'Check texts', epistemicLimit: 'None' }],
          action: 'Raka reads a message.',
          shift: 'Decides to stay.',
        },
      ],
      endingImageOrBeat: 'Raka pockets the phone.',
    }
    const prompt = buildNovelProsePrompt({
      deck: SAMPLE_DECK,
      blueprint: SAMPLE_BLUEPRINT,
      scenePlan,
      lengthWords: 2000,
      vocabLevel: 3,
      register: 'casual',
    })
    expect(prompt).toContain('WhatsApp messages')
    expect(prompt).toContain('sungkan/basa-basi')
  })
})

describe('script format prompts', () => {
  const SCRIPT_BLUEPRINT: NovelBlueprint = {
    ...SAMPLE_BLUEPRINT,
    format: 'script',
    pov: 'third',
  }

  it('defaults buildArchitectPrompt to script mode with everyday small talk and no narrator POV', () => {
    const prompt = buildArchitectPrompt({
      deck: SAMPLE_DECK,
      totalChapters: 5,
      lengthWords: 500,
      register: 'friend',
    })
    expect(prompt).toContain('everyday drama/sitcom script')
    expect(prompt).toContain('EVERYDAY SMALL TALK')
    expect(prompt).toContain('basa-basi')
    expect(prompt).not.toContain('narratorName')
  })

  it('enforces two-speaker minimum, small talk, and spoken-only endings in script Director prompt', () => {
    const { prompt } = buildDirectorPrompt({
      blueprint: SCRIPT_BLUEPRINT,
      chapterNumber: 1,
      lengthWords: 2000,
      register: 'casual',
    })
    expect(prompt).toContain('Format: Pure spoken script (zero prose narration)')
    expect(prompt).toContain('TWO-SPEAKER MINIMUM')
    expect(prompt).toContain('EVERYDAY SMALL TALK & PRACTICAL SITUATIONS')
    expect(prompt).toContain('SPOKEN-ONLY ACTION & ENDING')
    expect(prompt).toContain('4 to 6 full conversational scenes')
    expect(prompt).not.toContain('FIRST-PERSON POV CONSTRAINT')
  })

  it('enforces strict zero-narration script format in buildNovelProsePrompt', () => {
    const scenePlan: ScenePlan = {
      chapterNumber: 1,
      role: 'grounding',
      scenes: [
        {
          setting: 'Warung kopi dekat kos',
          present: ['Raka', 'Sari'],
          characterPositions: [
            { name: 'Raka', sceneGoal: 'Order coffee and ask about rent', epistemicLimit: 'Knows nothing yet' },
          ],
          action: 'They order coffee and chat before bringing up the kos rent.',
          shift: 'Sari agrees to talk later.',
        },
      ],
      endingImageOrBeat: 'Sari tells Raka not to forget the receipt.',
    }
    const prompt = buildNovelProsePrompt({
      deck: SAMPLE_DECK,
      blueprint: SCRIPT_BLUEPRINT,
      scenePlan,
      lengthWords: 500,
      vocabLevel: 2,
      register: 'friend',
    })
    expect(prompt).toContain('SCRIPT FORMAT & CONVERSATION CRAFT')
    expect(prompt).toContain('STRICT ZERO-NARRATION RULE')
    expect(prompt).toContain('Name: spoken line')
    expect(prompt).toContain('SNAPPY, USABLE SMALL TALK')
    expect(prompt).not.toContain('TOLD BY A FRIEND')
    expect(prompt).not.toContain('PROSE CRAFT')
  })
})
