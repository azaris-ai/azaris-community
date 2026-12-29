import { Component, type ReactNode } from 'react'
import { Button } from '../ui'

/** One short message in the middle of the screen, with one way on. */
export const Notice = ({ title, text, action, onAction }: { title: string; text: string; action: string; onAction: () => void }) =>
  <div className="fr-notice" role="alert"><h1>{title}</h1><p>{text}</p><Button variant="outline" size="lg" onClick={onAction}>{action}</Button></div>

const reloaded = 'azaris.community.reloadedForUpdate'
const isMissingFile = (error: unknown) => /dynamically imported module|importing a module script|preload css/i.test(String(error))

/** After an update, an open tab asks for files the new version no longer has.
 * One reload brings the new version. */
function reloadForUpdate() {
  try {
    if (Date.now() - Number(sessionStorage.getItem(reloaded)) < 60_000) return
    sessionStorage.setItem(reloaded, String(Date.now()))
  } catch { return }
  window.location.reload()
}

/** Keeps a crash inside its own part of the screen. A new `at` tries again. */
export class ErrorBoundary extends Component<{ at?: string; children: ReactNode }, { error?: unknown }> {
  state: { error?: unknown } = {}
  static getDerivedStateFromError = (error: unknown) => ({ error })
  componentDidCatch(error: unknown) { if (isMissingFile(error)) reloadForUpdate() }
  componentDidUpdate(before: { at?: string }) {
    if (before.at !== this.props.at && this.state.error !== undefined) this.setState({ error: undefined })
  }
  render() {
    if (this.state.error === undefined) return this.props.children
    return <Notice title="Something went wrong" text="Try again. If it keeps happening, reload the page." action="Try again"
      onAction={() => isMissingFile(this.state.error) ? window.location.reload() : this.setState({ error: undefined })}/>
  }
}
