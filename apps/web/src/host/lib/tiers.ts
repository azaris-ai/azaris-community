// The hosted product's own models come in tiers that a plan can lock. Here
// every model is the owner's own.
export const TIER_BLURB: Record<string, string> = {}
export const tierLock = (_model: unknown, _plan: unknown): string | null => null
export const tierLockLabel = (_plan: unknown) => ''

/** What an agent does when it can't change model in place. */
export const restartsOnce = 'restarts once first'
