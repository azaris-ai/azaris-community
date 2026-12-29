import { useSyncExternalStore } from 'react'
import { X } from 'lucide-react'

export type ToastInput = {
  title: string
  text?: string
  action?: { label: string; onClick: () => void | Promise<void> }
  /** Milliseconds on screen. 0 keeps it until it is dismissed. */
  duration?: number
}

let shown: (ToastInput & { id: number })[] = []
let count = 0
const listeners = new Set<() => void>()

function set(next: typeof shown) {
  shown = next
  listeners.forEach(update => update())
}

export const dismissToast = (id: number) => set(shown.filter(t => t.id !== id))

/** Say that something happened. Call it from anywhere; the frame draws it. */
export function toast(input: ToastInput) {
  const id = ++count
  set([...shown, { ...input, id }])
  const duration = input.duration ?? 8000
  if (duration > 0) setTimeout(() => dismissToast(id), duration)
  return id
}

/** Toast what went wrong with an action that has nowhere else to say it. */
export function toastError(title: string, error?: unknown) {
  toast({ title, text: error instanceof Error ? error.message : undefined })
}

export function Toaster() {
  const items = useSyncExternalStore(update => { listeners.add(update); return () => listeners.delete(update) }, () => shown)
  return <div className="ui-toasts">
    {items.map(({ id, title, text, action }) => <div key={id} role="status" className="ui-toast">
      <div><p>{title}</p>{text && <p>{text}</p>}</div>
      {action && <button type="button" className="ui-toast-action" onClick={() => { void action.onClick(); dismissToast(id) }}>{action.label}</button>}
      <button type="button" className="ui-toast-close" aria-label="Dismiss" onClick={() => dismissToast(id)}><X size={14}/></button>
    </div>)}
  </div>
}
