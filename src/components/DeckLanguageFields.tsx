import { sameLanguage } from '../meaningLanguage'

/** Offered as you type; any other language can be written in. */
const LEARN_CHOICES = ['English', 'Bahasa Indonesia', 'Mandarin Chinese', 'Spanish', 'French', 'Italian', 'German']
const MEANING_CHOICES = ['English', 'French', 'Spanish', 'Portuguese', 'Italian', 'German', 'Dutch', 'Arabic']

interface Props {
  idPrefix: string
  language: string
  meaningLanguage: string
  onLanguage: (v: string) => void
  onMeaningLanguage: (v: string) => void
  onEnter: () => void
}

/** The two languages of a deck: the one being learned, and the one its
 *  meanings and translations are written in. */
export function DeckLanguageFields({
  idPrefix,
  language,
  meaningLanguage,
  onLanguage,
  onMeaningLanguage,
  onEnter,
}: Props) {
  const enter = (e: { key: string }) => e.key === 'Enter' && onEnter()
  return (
    <>
      <div className="field">
        <label htmlFor={`${idPrefix}-lang`}>Language to learn</label>
        <input
          id={`${idPrefix}-lang`}
          list={`${idPrefix}-lang-list`}
          value={language}
          onChange={(e) => onLanguage(e.target.value)}
          onKeyDown={enter}
        />
        <datalist id={`${idPrefix}-lang-list`}>
          {LEARN_CHOICES.map((l) => (
            <option key={l} value={l} />
          ))}
        </datalist>
      </div>
      <div className="field">
        <label htmlFor={`${idPrefix}-meaning-lang`}>Meanings and translations in</label>
        <input
          id={`${idPrefix}-meaning-lang`}
          list={`${idPrefix}-meaning-lang-list`}
          value={meaningLanguage}
          onChange={(e) => onMeaningLanguage(e.target.value)}
          onKeyDown={enter}
          placeholder="e.g. French"
        />
        <datalist id={`${idPrefix}-meaning-lang-list`}>
          {MEANING_CHOICES.map((l) => (
            <option key={l} value={l} />
          ))}
        </datalist>
        <p className="note">
          {sameLanguage(language, meaningLanguage)
            ? 'This is the language being learned, so nothing will be translated. Choose one the reader already knows.'
            : 'The language the reader already knows.'}
        </p>
      </div>
    </>
  )
}
