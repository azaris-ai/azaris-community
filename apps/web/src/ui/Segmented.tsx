import type { ReactNode } from 'react'

/** A short row of choices where one is always on. */
export function Segmented<T extends string>({ label, value, options, onChange, disabled }: {
  label: string; value: T; options: readonly { value: T; label: ReactNode }[]; onChange: (value: T) => void; disabled?: boolean
}) {
  function move(e: React.KeyboardEvent<HTMLDivElement>) {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!step || disabled) return
    e.preventDefault()
    const next = (options.findIndex(o => o.value === value) + step + options.length) % options.length
    onChange(options[next].value)
    ;(e.currentTarget.children[next] as HTMLElement).focus()
  }
  return <div role="radiogroup" aria-label={label} className="ui-segmented" onKeyDown={move}>
    {options.map(o => <button key={o.value} type="button" role="radio" aria-checked={o.value === value} tabIndex={o.value === value ? 0 : -1}
      disabled={disabled} onClick={() => onChange(o.value)}>{o.label}</button>)}
  </div>
}
