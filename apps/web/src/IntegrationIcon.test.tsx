import { expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ProviderIcon } from '@azaris/ui/provider-icon'
import { IntegrationIcon, REMOTE_LOGO_BASE, integrationLogo } from './IntegrationIcon'
import { apps } from './appDirectory'
import { featuredIntegrations } from './screens/integrations/featuredIntegrations'

it('bundles logos for every featured app and native connector', () => {
  const native = ['telegram','inkbox','composio','custom_mcp','github','whatsapp_channel','whatsapp_cloud','teams','imessage','buzz','email','google_workspace','m365']
  for (const id of [...native,...featuredIntegrations.map(app=>app.icon)]) {
    const src = integrationLogo(id, false)
    expect(src, id).toMatch(/^\/.*\.svg/)
    expect(integrationLogo(id, true)).toBe(src)
    const html = renderToStaticMarkup(<IntegrationIcon id={id}/>)
    expect(html).toContain('class="int-provider-logo"')
    expect(html).toContain(`data-provider="${id.replace(/^app:/, '')}"`)
    expect(html).toContain('loading="lazy"')
    expect(html).toContain('referrerPolicy="no-referrer"')
    expect(html).toContain('width="40"')
    expect(html).toContain('height="40"')
    expect(html).toContain('alt=""')
  }
})

it('uses the hosted logo service only for public directory entries in Live', () => {
  const app = apps.find(app=>!integrationLogo('app:'+app.slug,false))!
  if (REMOTE_LOGO_BASE) {
    expect(REMOTE_LOGO_BASE).toBe('https://logos.composio.dev/api/')
    expect(integrationLogo('app:'+app.slug,true)).toBe('https://logos.composio.dev/api/'+app.slug)
  } else {
    expect(integrationLogo('app:'+app.slug,true)).toBeUndefined()
    const liveHtml = renderToStaticMarkup(<IntegrationIcon id={'app:'+app.slug} live={true}/>)
    expect(liveHtml).not.toContain('<img')
    expect(liveHtml).toContain(`>${app.slug.slice(0, 1).toUpperCase()}<`)
  }
  expect(integrationLogo('app:'+app.slug,false)).toBeUndefined()
  for (const id of ['app:../../escape','app:other.invalid','app:not_a_real_toolkit','private_url']) {
    expect(integrationLogo(id,true)).toBeUndefined()
  }
})

it('renders community fallbacks when no logo URL is resolved', () => {
  const unbundled = apps.find(app => !integrationLogo('app:' + app.slug, false))!
  const initialHtml = renderToStaticMarkup(<IntegrationIcon id={'app:' + unbundled.slug} live={false}/>)
  expect(initialHtml).not.toContain('<img')
  expect(initialHtml).toContain('class="int-tile-icon int-tile-icon-demo"')
  expect(initialHtml).toContain(`>${unbundled.slug.slice(0, 1).toUpperCase()}<`)
})

it('keeps networking policy, alt text, classnames and fallback caller-owned on ProviderIcon', () => {
  const tileHtml = renderToStaticMarkup(
    <ProviderIcon src="/providers/gmail.svg" alt="Gmail" loading="lazy" className="size-10 rounded-xl" />,
  )
  expect(tileHtml).toContain('<img')
  expect(tileHtml).toContain('src="/providers/gmail.svg"')
  expect(tileHtml).toContain('alt="Gmail"')
  expect(tileHtml).toContain('loading="lazy"')
  expect(tileHtml).toContain('class="size-10 rounded-xl"')
  expect(tileHtml).not.toContain('referrerPolicy')
  expect(tileHtml).not.toContain('data-provider')

  const stackHtml = renderToStaticMarkup(
    <ProviderIcon src="/providers/slack.svg" alt="" className="size-8 rounded-lg ring-2 ring-card" />,
  )
  expect(stackHtml).toContain('alt=""')
  expect(stackHtml).toContain('class="size-8 rounded-lg ring-2 ring-card"')
  expect(stackHtml).not.toContain('loading=')

  expect(renderToStaticMarkup(<ProviderIcon src={undefined} alt="Missing" />)).toBe('')
  expect(
    renderToStaticMarkup(
      <ProviderIcon src={undefined} alt="" fallback={<span data-fallback="">F</span>} />,
    ),
  ).toBe('<span data-fallback="">F</span>')
})
