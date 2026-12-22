# Flashy

Learn a language by reading stories written from your own words.

Flashy is a flashcard app with an AI story writer built in. You collect words
in a deck, and Flashy writes stories, dialogues or topic explainers using the
words you are learning, at the level you choose. Tap any word while reading to
see its meaning, add it to your deck, favorite it, or mark it as known. It has
extra support built in for English (contractions, irregular forms and phrasal
verbs), Indonesian (root/affix families and frequency lists)
and Chinese (pinyin, tone marks, character breakdowns and frequency rankings),
and works with any language Gemini can write.

It installs on a phone as an app (a PWA) and keeps all your data **on your
device** — there is no account and no database on a server.


## Simple mode

What a new install opens on: a way in, in French, for somebody who is
learning English and finds reading hard (`src/simple/`). Short stories, one
sentence at a time, each read aloud slowly with the word being said highlighted
(on devices whose voice reports it). Tap a word to hear it and see its French,
hear it spelled, or keep it. Only the English is spoken; French is text only.
The kept words come back in a spelling exercise: first
with letter tiles, then typed. Speed and difficulty are under *Réglages*, and
*Mode complet* there opens the full app, whose top bar has *Mode simple* to come
back. A device that already has decks in other languages keeps the full app until
someone switches.

## What it does

- **Decks and flashcards** with spaced repetition (it schedules each word for
  review just before you would forget it), plus an AI that suggests new words,
  examples and emoji.
- **Meanings in your own language**: each deck has a language to learn and a
  language its meanings, translations and notes are written in — English
  explained in French, for example. Set both when you create the deck, or later
  with *Edit deck*. The app's own menus are in English.
- **Stories, dialogues and Paste mode**: generate multi-chapter stories,
  everyday spoken scripts, or *Learn* series on real topics from your word
  bank, choosing length, difficulty and *Standard* or *Casual* speech — or
  paste your own text into the reader.
- **A reader built for learning**: new words and words in study are coloured,
  meanings (or Chinese tone marks) can sit above words, a pop-up dictionary
  shows roots, word families, character breakdowns and frequency ranks, and
  press-and-drag triage bubbles let you quickly add, favorite or mark words as
  known. Stories can be read aloud, with a one-handed pop-up mode on phones.
- **Scan** (Chinese decks): point the camera at a sign or menu, freeze it, and
  tap any word for its pinyin and meaning. New words are outlined in the same
  colours as in stories and go into the deck in one tap. It all runs on the
  phone: pictures are never saved or sent, and after a one-time download of
  about 40 MB it works offline.
- **Shortcuts**: hold down the app's icon on Android to scan Chinese, or to go
  straight back into your latest Chinese or Indonesian novel.
- **Favorites, Listen and Translate**: star words to review in dedicated
  Favorites sessions, hear your words read aloud, or translate short English
  dialogues into your language with hints and grading.
- **A dashboard**: words known, reading progress and speed, time spent,
  streaks, what's due, and the words you keep forgetting.
- **Backups**: download everything as one file and restore it on another
  device, export words as CSV, or keep a copy in a Google Sheet.

## Set up your own copy

You need three free accounts: **GitHub**, **Vercel** (hosting) and
**Google AI Studio** (for the Gemini API key). No coding is needed.

1. **Get a Gemini API key.** Go to
   [aistudio.google.com](https://aistudio.google.com), sign in, and choose
   *Get API key → Create API key*. Copy it. Gemini has a free tier; heavy use
   of stories may cost a little, billed by Google to your key.
2. **Copy the code.** On this project's GitHub page, press **Fork**. You now
   have your own copy.
3. **Put it online.** In [vercel.com](https://vercel.com), choose
   *Add New → Project*, pick your fork, and before pressing *Deploy* open
   **Environment Variables** and add these three:

   | Name | What to put |
   |---|---|
   | `GEMINI_API_KEY` | The key from step 1. |
   | `APP_PASSWORD` | Any password. Flashy asks for it once per device, so strangers who find your site can't use your key. |
   | `SESSION_SECRET` | A long random string, e.g. from `openssl rand -hex 32`, or just mash the keyboard for 40+ characters. It signs the login. |

   Press **Deploy**. After a minute Vercel gives you an address such as
   `your-flashy.vercel.app`.
4. **Open it on your phone**, enter your password, and add it to your home
   screen (Safari: *Share → Add to Home Screen*; Chrome: *⋮ → Install app*).

Vercel redeploys by itself whenever your fork on GitHub changes.

### Things to know

- **Your data lives in the browser** on each device. Two phones mean two
  separate word banks. Use **Options → Backup** to move everything to another
  device, and download a backup now and then — clearing the browser's data
  would erase it.
- **Everyone with your password shares your Gemini key** (and its costs), but
  each person's words stay on their own device.
- **Google Sheets export (optional).** Options → Google Sheets has the steps:
  you paste a small script into your own sheet and give Flashy its link.
- **Content filters.** Flashy switches off Gemini's adjustable safety filters
  so stories can include romance, violence and darker plots. Some content is
  still refused by Google whatever the settings; Flashy then says why.

## For developers

```bash
npm install
npm run dev      # the app at http://localhost:5173 (no password locally)
npm test         # unit tests
npm run build    # type-check and build
npm run lint
```

- **Stack:** React + TypeScript + Vite, IndexedDB via Dexie, deployed on
  Vercel. The only server code is in `api/`: a password login and
  `api/generate.ts`, which forwards prompts to Gemini so the key never
  reaches the browser.
- **AI features don't run locally.** `npm run dev` serves no API, so story
  and card generation fail there. `vercel dev` is meant to run the API, but it
  loads environment variables from the Vercel project rather than a local
  `.env`, so it only works if the *Development* environment on Vercel has the
  three variables set.
- **Trying prompt changes:** `scripts/story-lab.mts` runs the real story
  pipeline from the terminal against Gemini and prints the result. It reads
  the key from `.env.production.local`
  (`npx vercel env pull --environment=production .env.production.local`):

  ```bash
  npx tsx scripts/story-lab.mts novel "a ride to the beach"
  REGISTER=casual LENGTH=300 npx tsx scripts/story-lab.mts learn "how coffee is roasted"
  ```
- **Models** are pinned in `api/generate.ts` and can be changed without code
  through the `PLAN_MODEL`, `STORY_MODEL`, `FAST_MODEL` and `FALLBACK_MODEL`
  environment variables (see `.env.example`).

## Licence

[MIT](LICENSE) — use it, change it, share it.
