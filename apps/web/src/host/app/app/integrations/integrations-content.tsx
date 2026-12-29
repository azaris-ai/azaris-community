import type { TileGroup, TileHover } from '@/app/app/integrations/integrations-screen'
import type { TileKinds } from '@/lib/tile-search'
import { AppsContent } from '../../../../screens/integrations/AppsContent'
import { ChannelsContent } from '../../../../screens/channels/ChannelsContent'

export { INTEGRATIONS_BLURB } from '@/app/app/integrations/integrations-screen'

export type IntegrationsContentProps = {
  routeMode?: boolean
  kinds: TileKinds
  initialQuery?: string
  /** Go to the other kind's window, searching for the same. */
  onOtherKind?: (query: string) => void
  /** In the first setup: no request card, and only these tiles to begin with. */
  minimal?: boolean
  first?: readonly string[]
  hideSearch?: boolean
  groups?: TileGroup[]
  tileLines?: Record<string, string>
  tileColumns?: string
  onTileHover?: (tile: TileHover | null) => void
  /** Whether anything of this kind is connected, whenever that changes. */
  onConnected?: (connected: boolean) => void
}

/** What stands in the Integrations and Ways to talk windows. */
export const IntegrationsContent = (props: IntegrationsContentProps) => props.kinds === 'channels' ? <ChannelsContent {...props}/> : <AppsContent {...props}/>
