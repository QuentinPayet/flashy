import { Icon } from './Icon'

interface Props {
  active: boolean
  onToggle: () => void
  /** Word being favorited — used for an unambiguous accessible label. */
  word?: string
  disabled?: boolean
  /** Visual variant suited to the host surface. */
  variant?: 'icon' | 'chip' | 'card' | 'thumb' | 'labeled'
  /** Optional custom title override. */
  title?: string
  /** Optional extra CSS class. */
  className?: string
  /** Stop click propagation (useful inside clickable flashcards or rows). */
  stopPropagation?: boolean
}

export function FavoriteButton({
  active,
  onToggle,
  word,
  disabled,
  variant = 'icon',
  title,
  className,
  stopPropagation,
}: Props) {
  const label = word ? `Favorite ${word}` : 'Favorite'
  const tooltip =
    title ?? (active ? 'Remove from favorites' : 'Save to favorites to study later')

  const baseCls =
    variant === 'thumb'
      ? 'thumb-btn icon fav-btn'
      : variant === 'labeled'
        ? 'btn ghost small fav-btn labeled'
        : `fav-btn ${variant}`

  return (
    <button
      type="button"
      className={`${baseCls}${active ? ' is-fav' : ''}${className ? ` ${className}` : ''}`}
      aria-pressed={active}
      aria-label={variant === 'labeled' ? undefined : label}
      title={tooltip}
      disabled={disabled}
      onClick={(e) => {
        if (stopPropagation) e.stopPropagation()
        onToggle()
      }}
    >
      <Icon name={active ? 'starFilled' : 'star'} />
      {variant === 'labeled' && <span>{active ? 'Favorited' : 'Favorite'}</span>}
    </button>
  )
}
