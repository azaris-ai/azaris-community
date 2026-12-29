import { integrationLogo } from '../../IntegrationIcon'

const own: Record<string, string> = { googlesuper: 'google_workspace', meta: 'meta_ads' }

/** An app's logo, when this app has it. */
export const providerLogo = (slug: string) => integrationLogo(own[slug] ?? slug, false) ?? integrationLogo('app:' + slug, false)
