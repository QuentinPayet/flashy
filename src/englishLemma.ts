/** English inflection: the plain word behind a form of it, so a story's
 *  "went" or "stopped" is recognised as the "go" or "stop" in the deck.
 *
 *  Same bargain as `lemma.ts`: these are candidates, checked against the
 *  deck by the caller, so a made-up stem costs nothing. A real word that is
 *  the WRONG word does cost something — it hides vocabulary the reader has
 *  never met — so those are listed out (`NOT_INFLECTED`), and suffixes that
 *  build a new word (teacher, careful, kindness) are left on. */

const IRREGULAR: Record<string, string> = {}
const irregular = (base: string, forms: string) => {
  for (const f of forms.split(' ')) IRREGULAR[f] = base
}

for (const row of `be:am is are was were been
have:has had
do:does did done
go:goes went gone
say:said
make:made
get:got gotten
know:knew known
think:thought
take:took taken
see:saw seen
come:came
give:gave given
find:found
tell:told
feel:felt
leave:left
bring:brought
begin:began begun
keep:kept
hold:held
write:wrote written
stand:stood
hear:heard
mean:meant
meet:met
run:ran
pay:paid
sit:sat
speak:spoke spoken
lie:lay lain lying
lead:led
grow:grew grown
lose:lost
fall:fell fallen
send:sent
build:built
understand:understood
draw:drew drawn
break:broke broken
spend:spent
rise:risen
drive:drove driven
buy:bought
wear:wore worn
choose:chose chosen
catch:caught
teach:taught
sleep:slept
eat:ate eaten
drink:drank drunk
sing:sang sung
swim:swam swum
ring:rang rung
fly:flew flown flies
throw:threw thrown
forget:forgot forgotten
forgive:forgave forgiven
fight:fought
sell:sold
win:won
wake:woke woken
hide:hid hidden
ride:rode ridden
steal:stole stolen
shake:shook shaken
bite:bit bitten
blow:blew blown
freeze:froze frozen
feed:fed
hang:hung
shoot:shot
shine:shone
sink:sank sunk
stick:stuck
strike:struck
swear:swore sworn
sweep:swept
tear:tore torn
become:became
dig:dug
deal:dealt
dream:dreamt
learn:learnt
burn:burnt
smell:smelt
spell:spelt
lend:lent
bend:bent
light:lit
slide:slid
show:shown
die:dying
tie:tying
man:men
woman:women
child:children
person:people
foot:feet
tooth:teeth
mouse:mice
goose:geese
wife:wives
life:lives
knife:knives
leaf:leaves
shelf:shelves
half:halves
wolf:wolves
thief:thieves
loaf:loaves
good:better best
bad:worse worst
far:further farther furthest farthest
big:bigger
small:smaller
old:older
young:younger
long:longer
short:shorter
tall:taller
high:higher
low:lower
fast:faster
slow:slower
cheap:cheaper
hard:harder
late:later
near:nearer
large:larger
nice:nicer
hot:hotter
cold:colder
warm:warmer
strong:stronger
weak:weaker
great:greater
close:closer
clear:clearer
quick:quicker
quiet:quieter
kind:kinder
dark:darker
new:newer
few:fewer
safe:safer
i:me my mine
he:him his
she:her hers
we:us our ours
they:them their theirs
you:your yours
it:its
a:an`.split('\n')) {
  const [base, forms] = row.split(':')
  irregular(base, forms)
}

/** Words that look like a form of another word and are not one. */
const NOT_INFLECTED = new Set(
  `news evening morning building meeting wedding ceiling during nothing something anything everything
   clothing goods customs glasses means species series always perhaps
   sometimes besides afterwards towards yes this thus plus gas bus lens hundred sacred naked wicked
   indeed need seed speed bleed breed united interest forest honest guest rest test west nest chest
   request suggest arrest harvest modest carrier barrier pier soldier premier earring string spring
   outskirts surroundings savings lodgings`.split(/\s+/),
)

const HAS_VOWEL = /[aeiouy]/
/** One short syllable ending consonant-vowel-consonant: stop, run, hop. These
 *  double their last letter before -ed and -ing, so "hoping" is not "hop". */
const SHORT_CVC = /^[^aeiou]*[aeiouy][^aeiouwxy]$/
const DOUBLED = /([bdfglmnprtvz])\1$/

/** The stem left by -ed, -ing or -est, in the spellings it could have had. */
function restore(stem: string): string[] {
  if (stem.length < 2 || !HAS_VOWEL.test(stem)) return []
  if (DOUBLED.test(stem)) return [stem.slice(0, -1), stem] // stopped → stop, called → call
  if (SHORT_CVC.test(stem) && stem.length > 2) return [`${stem}e`] // hoping → hope
  return [stem, `${stem}e`] // walked → walk, arrived → arrive
}

/** What a contraction or possessive leaves once its ending is off. */
function bare(word: string): string | null {
  if (word === "won't") return 'will'
  if (word === "can't") return 'can'
  if (word === "shan't") return 'shall'
  const m = word.match(/^(.+?)(?:n't|'(?:s|re|ve|ll|d|m)|')$/)
  return m ? m[1] : null
}

/** The plain words `word` could be a form of, nearest first, itself left out. */
export function englishBases(word: string): string[] {
  const w = word.toLowerCase().replace(/’/g, "'")
  const out = new Set<string>()
  const open = bare(w)
  if (open) out.add(open)
  const v = open ?? w
  const irr = Object.hasOwn(IRREGULAR, v) ? IRREGULAR[v] : undefined
  if (irr) out.add(irr)
  else if (!NOT_INFLECTED.has(v)) {
    if (/ies$/.test(v) && v.length > 4) out.add(`${v.slice(0, -3)}y`)
    if (/(?:s|x|z|ch|sh|o)es$/.test(v)) out.add(v.slice(0, -2))
    if (/[^siu]s$/.test(v) && v.length > 3) out.add(v.slice(0, -1))
    if (/ied$/.test(v) && v.length > 4) out.add(`${v.slice(0, -3)}y`)
    else if (/[^e]ed$/.test(v)) for (const s of restore(v.slice(0, -2))) out.add(s)
    else if (/eed$/.test(v) && v.length > 5) out.add(v.slice(0, -1)) // agreed → agree
    if (/ing$/.test(v)) for (const s of restore(v.slice(0, -3))) out.add(s)
    if (/iest$/.test(v)) out.add(`${v.slice(0, -4)}y`)
    else if (/est$/.test(v) && v.length > 5) for (const s of restore(v.slice(0, -3))) out.add(s)
    if (/ier$/.test(v)) out.add(`${v.slice(0, -3)}y`)
  }
  out.delete(w)
  return [...out]
}

const FAMILY_SUFFIXES = ['er', 'or', 'ly', 'ful', 'less', 'ness', 'ment', 'able', 'ion', 'ation', 'y', 'ish']
const FAMILY_PREFIXES = ['un', 're', 'dis', 'im', 'in', 'mis', 'over', 'under']

/** Every stem a word could share with its family: teacher → teach,
 *  unhappily → happy. Loose, and only for finding a named root's relatives. */
export function englishFamilyStems(word: string): Set<string> {
  const w = word.toLowerCase().replace(/’/g, "'")
  const out = new Set([w, ...englishBases(w)])
  for (let pass = 0; pass < 2; pass++) {
    for (const s of [...out]) {
      for (const suf of FAMILY_SUFFIXES) {
        if (!s.endsWith(suf) || s.length - suf.length < 3) continue
        const stem = s.slice(0, -suf.length)
        out.add(stem)
        out.add(`${stem}e`)
        if (stem.endsWith('i')) out.add(`${stem.slice(0, -1)}y`)
        if (DOUBLED.test(stem)) out.add(stem.slice(0, -1))
      }
      for (const pre of FAMILY_PREFIXES) {
        if (s.startsWith(pre) && s.length - pre.length >= 3) out.add(s.slice(pre.length))
      }
    }
  }
  return out
}
