import { ChannelsModal } from '@/app/_components/shell2/channels-modal'
import { closeOverlay } from '../../app/overlays'
import { useAgent } from '../../app/store'
import type { ConnectorView } from '../../connectorLinks'
import { CardToOpenProvider } from '../cardToOpen'

/** Ways to talk, over whatever is open. */
export default function ChannelsOverlay({ view }: { view: Extract<ConnectorView, { kind: 'talk' }> }) {
  const { id } = useAgent()
  return <div className="tw"><CardToOpenProvider key={id + view.id} value={view}>
    <ChannelsModal open onOpenChange={open => { if (!open) closeOverlay() }}/></CardToOpenProvider></div>
}
