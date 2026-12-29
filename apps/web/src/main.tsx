import { createRoot } from 'react-dom/client'
import { getRoute } from './app/router'
import { startStore } from './app/store'
import { startPrefs } from './app/workspacePrefs'
import { ErrorBoundary } from './frame/ErrorScreen'
import { Frame } from './frame/Frame'
import { Toaster } from './ui'
import './base.css'
import './screens/shared.css'

void startStore(getRoute().agent).then(startPrefs)
createRoot(document.getElementById('root')!).render(<ErrorBoundary><Frame/><Toaster/></ErrorBoundary>)
