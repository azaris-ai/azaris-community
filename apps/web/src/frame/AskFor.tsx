import { lazy, Suspense } from 'react'
import { createPortal } from 'react-dom'

const Feedback = lazy(() => import('./Feedback'))

/** Asking for an app that isn't in the list. */
export const AskFor = ({ onClose }: { onClose: () => void }) => createPortal(<Suspense><Feedback first="Integration" onClose={onClose}/></Suspense>, document.body)
