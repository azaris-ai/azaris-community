import { openOverlay } from '../../app/overlays'

// The windows the shared screens open.

export const openNewAgent = () => openOverlay({ kind: 'create-agent' })
export const openDeleteAgent = (agent: string) => openOverlay({ kind: 'delete-agent', agent })
export const openWaysToTalk = () => openOverlay({ kind: 'talk' })
