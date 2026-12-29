import { PluginsModal } from '@/app/_components/shell2/plugins-modal'
import { closeOverlay, openOverlay } from '../../app/overlays'
import { useAgent } from '../../app/store'
import type { ConnectorView } from '../../connectorLinks'
import { CardToOpenProvider } from '../cardToOpen'

const toChannels = () => openOverlay({ kind: 'talk' })

/** Integrations, over whatever is open. */
export default function IntegrationsOverlay({ view }: { view: Extract<ConnectorView, { kind: 'plugins' }> }) {
  const { id } = useAgent()
  return <div className="tw"><CardToOpenProvider key={id + view.id + view.query} value={{ id: view.id, onBack: view.fromTalk ? toChannels : undefined }}>
    <PluginsModal open onOpenChange={open => { if (!open) closeOverlay() }} initialQuery={view.query}/></CardToOpenProvider></div>
}
