import { channelTile } from '../../screens/channels/channelCatalog'
import { featuredIntegrations } from '../../screens/integrations/featuredIntegrations'
import { providerLogo } from './provider-logo'

export const appNamed = (card: string) => featuredIntegrations.find(i => i.id === card || i.toolkit === card)

export const tileLogo = (card: string) => providerLogo(card)
export const tileName = (card: string) => channelTile(card)?.name ?? appNamed(card)?.name ??
  card.split(/[_-]/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
