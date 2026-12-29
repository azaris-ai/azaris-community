import type { Account, AppsState, Catalog } from '../screens/integrations/api'

// Connected apps for the stand-in server: a few cards of each kind, and
// accounts that change when a card says so.

const secret = (key: string, label: string, placeholder: string) => ({ key, label, placeholder, secret: true })

export const catalog: Catalog = {
  apps: {
    notion: { id: 'notion', name: 'Notion', kind: 'key', about: 'Read and write pages, databases, and blocks.', max: 1,
      link: { label: 'Notion → My integrations → New integration (then share pages with it)', url: 'https://www.notion.so/my-integrations' }, fields: [secret('token', 'Integration token', 'ntn_… or secret_…')] },
    github: { id: 'github', name: 'GitHub', kind: 'key', about: 'Issues, pull requests, code review, and repo management.', max: 5, noun: 'account', example: 'Work',
      link: { label: 'GitHub → Settings → Developer settings → Personal access tokens', url: 'https://github.com/settings/personal-access-tokens' }, fields: [secret('token', 'Personal access token', 'ghp_… or github_pat_…')] },
    supabase: { id: 'supabase', name: 'Supabase', kind: 'key', about: "Query your project's database. Read-only unless you allow writes.", max: 5, noun: 'project', label: 'project_ref',
      fields: [secret('token', 'Personal access token', 'sbp_…'), { key: 'project_ref', label: 'Project ref' }],
      switch: { label: 'Allow writes', on: 'Your agent can insert, update and delete rows.', off: "Your agent can read tables but can't change anything." } },
    shopify: { id: 'shopify', name: 'Shopify', kind: 'key', about: 'Orders, products, and customer reporting — for each store you connect.', max: 5, noun: 'store', label: 'store_domain',
      fields: [{ key: 'auth_method', label: 'Connection method', options: ['client_credentials', 'access_token'], optionLabels: ['Dev Dashboard app (automatic renewal)', 'Existing Admin API token (manual replacement)'], optionHelp: ['Azaris renews the access.', 'For existing tokens only.'] },
        { key: 'client_id', label: 'Client ID', when: 'auth_method=client_credentials' }, { ...secret('client_secret', 'Client secret', ''), when: 'auth_method=client_credentials' },
        { ...secret('access_token', 'Admin API access token', ''), when: 'auth_method=access_token' }, { key: 'store_domain', label: 'Store domain' },
        { key: 'read_only', label: 'Read-only reporting', checkbox: true, on: true, help: 'Only reporting tools are available.', helpOff: 'The agent can use the full Admin API.' }] },
    kalshi: { id: 'kalshi', name: 'Kalshi', kind: 'key', about: 'Look up prediction-market odds.', max: 1, how: ['A Kalshi API key can read and trade your whole account.'],
      fields: [{ key: 'key_id', label: 'Key ID' }, { ...secret('private_key', 'Private key', ''), multiline: true },
        { key: 'trade_mode', label: 'Trading', options: ['ask', 'auto'], optionLabels: ['Ask me before each order', 'Trade on its own, within limits'], optionHelp: ['', 'Each buy stays under the per-order limit.'], when: 'allow=yes' },
        { key: 'max_order', label: 'Most per order ($)', optional: true, when: 'trade_mode=auto' }, { key: 'max_day', label: 'Most per 24 hours ($)', optional: true, when: 'trade_mode=auto' }],
      switch: { label: 'Allow placing and cancelling orders', on: 'Your agent can place and cancel orders.', off: "Off: your agent can't trade." } },
    plaud: { id: 'plaud', name: 'Plaud', kind: 'oauth', about: 'Recordings, transcripts and AI summaries from your Plaud NotePin or Note.', max: 1,
      how: ['Sign in to Plaud and your agent can find your recordings and read their transcripts and summaries.'], link: { label: 'plaud.ai', url: 'https://www.plaud.ai' } },
    spotify: { id: 'spotify', name: 'Spotify', kind: 'oauth', about: "Your music, playlists and what's playing.", max: 1, ownApp: true, return: 'http://127.0.0.1:3212/api/apps/return',
      how: ['Your agent can play music on your devices.', 'Spotify connects through a free app you make in your own Spotify account.'],
      steps: ['Sign in to the [Spotify developer dashboard](https://developer.spotify.com/dashboard) and add this Redirect URI: {return}', 'Copy the Client ID and paste it below.'],
      link: { label: 'Spotify developer dashboard', url: 'https://developer.spotify.com/dashboard' }, fields: [{ key: 'client_id', label: 'Client ID' }] },
    zoom: { id: 'zoom', name: 'Zoom', kind: 'key', about: 'Schedule meetings.', max: 1, how: ['Create a Server-to-Server OAuth app and add these scopes.'], scopes: ['meeting:read:meeting:admin'],
      fields: [{ key: 'account_id', label: 'Account ID' }] },
    m365: { id: 'm365', name: 'Microsoft 365', kind: 'device', about: 'Outlook mail, Calendar, OneDrive, Excel and Teams via Microsoft Graph.', max: 5, noun: 'account',
      fields: [{ key: 'account_type', label: 'Account type', options: ['personal', 'work'], optionLabels: ['Personal', 'Work or school'] }] },
    email: { id: 'email', name: 'Email (IMAP)', kind: 'email', about: 'iCloud, Yahoo, AOL, Namecheap Private Email, Fastmail, Zoho, or any IMAP mailbox.', max: 10, noun: 'mailbox', label: 'email',
      fields: [{ key: 'provider', label: 'Provider' }, { key: 'email', label: 'Email address' }, secret('password', 'App password', ''), { key: 'name', label: 'Name on sent mail', optional: true },
        ...['login', 'imap_host', 'imap_port', 'smtp_host', 'smtp_port'].map(key => ({ key, label: key, optional: true })),
        ...['imap_security', 'smtp_security'].map(key => ({ key, label: key, options: ['tls', 'starttls'], optionLabels: ['TLS (implicit)', 'STARTTLS'] }))] },
    custom_mcp: { id: 'custom_mcp', name: 'Custom MCP server', kind: 'custom', about: 'Connect your own app, or any service that runs an MCP server with a sign-in, a secret address or an API key.', max: 5, noun: 'server' },
    composio_connect: { id: 'composio_connect', name: 'Composio (your account)', kind: 'composio', about: 'Bring the apps you already connected in your own Composio account, without connecting them again.', max: 1,
      how: ['Sign in with your Composio account, or make a free one on the way.', "To use a key, open For You → AI Clients in Composio's dashboard and copy a consumer key."],
      link: { label: "Open Composio's dashboard", url: 'https://dashboard.composio.dev' }, fields: [secret('api_key', 'Consumer key', 'ck_…')] },
    inkbox: { id: 'inkbox', name: 'Inkbox', kind: 'key', about: 'An inbox and a phone number of its own for each agent.', max: 1, fields: [secret('api_key', 'Identity key', 'ApiKey_…')] },
  },
  more: [{ id: 'zotero', name: 'Zotero', category: 'Work & docs', toolkit: 'zotero', about: 'References and citations.' }, { id: 'strava', name: 'Strava', category: 'Home & devices', toolkit: 'strava' }],
}

export type AppsMock = Partial<Pick<AppsState, 'accounts' | 'relink' | 'available' | 'reason'>>

export function mockApps(start: AppsMock, agents: () => AppsState['agents']) {
  let accounts: Account[] = start.accounts ?? [], relink = start.relink
  let made = 1
  const state = (): AppsState => ({ available: start.available ?? true, reason: start.reason, accounts, relink, agents: agents().map(({ id, name, color }) => ({ id, name, color })) })
  const add = (app: string, values: Record<string, string> = {}, more: Partial<Account> = {}) => {
    const taken = accounts.filter(a => a.app === app).length, { fields = [], label } = catalog.apps[app]
    const open = Object.entries(values).filter(([key]) => !fields.find(f => f.key === key)?.secret && !['url', 'token'].includes(key))
    accounts = [...accounts, { id: taken ? `${app}_${++made}` : app, app, tools: 12, checked: Date.now(), values: Object.fromEntries(open),
      ...(label && values[label] ? { label: values[label] } : {}), saved: Object.keys(values).filter(key => fields.find(f => f.key === key)?.secret), ...more }]
    return accounts.at(-1)!.id
  }
  /** The same choice as the switches on a card, seen from one agent. */
  const ofAgent = (agent: string, post?: { id: string; on: boolean }) => {
    if (post) accounts = accounts.map(a => a.id !== post.id ? a : { ...a, access: { later: a.access?.later ?? true, agents: { ...a.access?.agents, [agent]: post.on } } })
    return { apps: accounts.map(a => {
      const own = a.app === 'custom_mcp', { host, login } = a.values ?? {}
      return { id: a.id, app: a.app, name: own && a.label || catalog.apps[a.app].name, account: own ? host === a.label ? undefined : host : [a.label, login].filter(Boolean).join(' · ') || undefined, on: a.access?.agents[agent] ?? a.access?.later ?? true }
    }) }
  }
  const answer = (post: any): { status: number; body: object } => {
    if (!post) return { status: 200, body: state() }
    const have = accounts.find(a => a.id === post.account)
    const change = (next: Partial<Account>) => { accounts = accounts.map(a => a === have ? { ...a, ...next } : a) }
    const kit = (next: object) => change({ toolkits: have?.toolkits?.map(t => t.id === post.toolkit ? { ...t, ...next } : t) })
    let extra = {}
    switch (post.action) {
      case 'connect': {
        if (Object.values(post.values ?? {}).includes('wrong')) return { status: 422, body: { error: 'This key was refused. Copy it again.', state: state() } }
        const host = post.values?.url && new URL(post.values.url).hostname
        if (have) change({ problem: undefined, reconnect: undefined, checked: Date.now(), values: { ...have.values, ...post.values } })
        extra = { account: have?.id ?? add(post.app, post.values, { ...(post.label && { label: post.label }), ...(host && { values: { host } }) }) }
        break
      }
      case 'sign-in': extra = { signIn: { url: 'https://example.com/authorize', redirect: '/oauth/callback', state: 's' } }; break
      case 'device-start': extra = { device: { state: 'd', code: 'ABCD-1234', url: 'https://example.com/device', every: 3 } }; break
      case 'device-poll': extra = { account: add('m365', {}, { label: 'me@example.com', signedIn: true }) }; break
      case 'composio': extra = { connected: false, url: 'https://example.com/connect' }; break
      case 'disconnect': accounts = accounts.filter(a => a !== have); break
      case 'rename': change({ label: post.label }); break
      case 'switch': if (post.toolkit) kit({ allow: post.on }); else change({ allow: post.on }); break
      case 'access': if (post.toolkit) kit({ access: post.access ?? undefined }); else change({ access: post.access ?? undefined }); break
      case 'dismiss': relink = undefined
    }
    return { status: 200, body: { ...extra, state: state() } }
  }
  return { answer, ofAgent }
}

/** For looking at pages: some of each. */
export const sampleApps: AppsMock = {
  accounts: [
    { id: 'notion', app: 'notion', tools: 9, checked: 1, saved: ['token'], access: { later: false, agents: { default: true } } },
    { id: 'github', app: 'github', label: 'Work', tools: 41, checked: 1, saved: ['token'] },
    { id: 'custom_mcp', app: 'custom_mcp', label: 'mcp.example.com', tools: 3, checked: 1, values: { host: 'mcp.example.com' }, saved: ['url'] },
    { id: 'composio_connect', app: 'composio_connect', tools: 6, checked: 1, saved: ['api_key'], toolkits: [{ id: 'trello', connected: true, allow: false, switch: 'Allow deleting and clearing', what: 'delete or clear data' }] },
  ],
}
