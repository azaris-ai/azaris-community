import { CHANNELS } from '@/app/app/integrations/integrations-screen'
import { tileLogo } from '@/lib/tile-logo'
import { CHANNEL_TILES } from './channelCatalog'

/** The apps an agent answers in, as the grid takes them. */
export const channelTiles = CHANNEL_TILES.map(({ id, name, keywords }) => ({ id, name, keywords: keywords + ' messaging', category: CHANNELS, icon: tileLogo(id), untitled: id === 'telegram' }))
