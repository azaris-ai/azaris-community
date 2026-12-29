import type { RuntimeSession } from '@/lib/types'

// This app's server names every session's channel itself.

export const sessionChannel = ({ source }: Pick<RuntimeSession, 'source'>) => source
/** Whether a session without a title is named for its channel, not its ID. */
export const isPlatformChannel = (_channel: string) => true
/** A routine's draft is the page asking, not a conversation. */
export const isListedSession = ({ source }: Pick<RuntimeSession, 'source'>) => source !== 'draft'
