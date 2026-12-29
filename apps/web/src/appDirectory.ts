import toolkits from './composio-toolkits.txt?raw'

// The names of the apps Composio reaches, refreshed with
// scripts/refresh_toolkits.py. What an app is called, not what is connected.
const names: Record<string, string> = {
  googlecalendar: 'Google Calendar', googledrive: 'Google Drive', googlesheets: 'Google Sheets', googledocs: 'Google Docs',
  googlemeet: 'Google Meet', googleforms: 'Google Forms', hubspot: 'HubSpot', linkedin: 'LinkedIn', twitter: 'X (Twitter)',
  youtube: 'YouTube', clickup: 'ClickUp', one_drive: 'OneDrive', whatsapp: 'WhatsApp',
}
const title = (slug: string) => names[slug] ??
  slug.split('_').map(s => s === 'mcp' ? 'MCP' : s.charAt(0).toUpperCase() + s.slice(1)).join(' ')

export const apps = toolkits.trim().split('\n').map(slug => ({ slug, name: title(slug) }))
