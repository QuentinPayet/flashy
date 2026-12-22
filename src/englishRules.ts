/** What the AI is told when the language being learned is English — the
 *  counterpart of the Indonesian and Chinese rules in `ai.ts`. */

/** Everyday speech. Named forms, because "casual English" on its own comes
 *  back as tidy written English with the contractions taken out. */
export const EN_SPOKEN_RULES = [
  `Use contractions wherever a speaker would: I'm, don't, can't, it's, we'll, I've, that's, didn't. "I do not know" and "it is late" sound like a textbook.`,
  `Use the everyday phrasal verbs people really say instead of the formal single verb: find out (not discover), put off (not postpone), pick up, give up, turn up, run out of, get along, figure out, look after.`,
  `Use the small words that carry real talk where a speaker would: well, so, actually, anyway, just, kind of, you know, right?, I mean, no worries, sounds good. A few per scene, not one on every line.`,
  `Reduced forms such as gonna, wanna, gotta and dunno are fine now and then between people who know each other. No heavy slang, no regional dialect spelling and no text-speak.`,
]

/** Kept out of every English story: the literary register a model slides into. */
export const EN_STORY_BANNED = [
  `Use "said" and "asked" for speech. Never murmured, exclaimed, retorted, mused, quipped or the like.`,
  `Never use bookish connectives or adverbs: whilst, thus, hence, moreover, nevertheless, upon, amidst, albeit.`,
  `Take the commonest synonym every single time: "look" not "gaze" or "glance", "start" not "commence", "buy" not "purchase", "need" not "require", "house" not "dwelling", "walk" not "stroll" or "trudge".`,
  `Keep common phrasal verbs (get up, look for, find out, turn off). Avoid a rare one or an idiom that cannot be guessed from the sentence.`,
]

/** Tapping works one word at a time, and in English a word's meaning often
 *  belongs to the words around it: "up" in "give up" means nothing alone. */
export const EN_GLOSS_RULE = [
  `ENGLISH ENTRIES — one entry per word as it is separated by spaces. Never make an entry of several words. A contraction (don't, she's, we'll) or a possessive (Tom's) is ONE entry, written as in the text.`,
  `When a word is part of a phrasal verb, a fixed expression or an idiom in its sentence, give the meaning of the whole expression and name it in brackets — for example, for both "gave" and "up" in "she gave up smoking", the meaning of "to give up", followed by "(give up)".`,
  `For a past, plural, -ing or comparative form, give the meaning of the form itself, and the plain form as "root" (went → go, children → child, better → good, stopped → stop).`,
].join('\n')

/** Three cumulative grammar levels for Translate, like the Indonesian ones. */
export const EN_LEVELS: string[][] = [
  [
    `Tenses: present simple, present continuous, and "be" / "have" / "there is". Commands are fine.`,
    `One clause per sentence, subject always stated. No relative clauses, no subordination.`,
    `Questions with do/does, be, can, and what, where, who, when, how, how much.`,
    `Allowed modals: can, want to, need to, would like.`,
    `4–10 words per turn.`,
  ],
  [
    `Also allowed: past simple (regular and the commonest irregular verbs), "going to" and "will" for the future.`,
    `Also allowed: comparatives, should, have to, could for polite requests.`,
    `At most one subordinate clause per turn, introduced by because, when, if or that.`,
    `4–14 words per turn.`,
  ],
  [
    `Also allowed: present perfect, past continuous, used to, might, first and second conditionals, everyday passives, relative clauses.`,
    `Common phrasal verbs are encouraged where a native speaker would use them.`,
    `4–18 words per turn.`,
  ],
]

/** What a grader must let through, and what it must catch. */
export const EN_ACCEPTANCE = [
  `ACCEPT SILENTLY — these are free variation in English, never errors:`,
  `• Contracted or full forms (I'm / I am, don't / do not), and gonna / going to.`,
  `• British or American spelling, vocabulary and usage ("Have you got…?" / "Do you have…?").`,
  `• will / going to / the present continuous for a plan, where all of them fit.`,
  `• Missing capital letters, apostrophes or final punctuation.`,
  `• Any word order or word choice a native speaker would use for the same meaning.`,
  `ALWAYS CORRECT — these are real errors and must be marked, as "close" when the meaning still lands:`,
  `• The missing -s of he / she / it ("she work").`,
  `• The wrong tense for the time meant, or a wrong irregular form ("I goed").`,
  `• A missing or wrong article (a, an, the) where English needs one.`,
  `• A question or a negative without its helper verb ("You like coffee?" as a plain question is fine in speech; "Where you live?" and "I no like" are not).`,
  `• A wrong preposition, or a dropped subject ("Is raining").`,
  `• A false friend, or a phrase translated word for word that no English speaker would say.`,
].join('\n')

/** Where an English story is set, and whose English it is written in. */
export const EN_STORY_TEXTURE = `ENGLISH-SPEAKING SETTING — Unless the reader's premise sets it elsewhere, ground the story in one real, specific place where people live in English (e.g., Bristol, Glasgow, Dublin, Chicago, Toronto, Melbourne) with ordinary lived detail rather than a generic placeless setting. Keep spelling and vocabulary to that one variety of English throughout.`
