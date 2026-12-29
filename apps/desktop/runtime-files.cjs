// The tracked files Docker needs to build the app on the customer's machine.
// A test holds this list against the COPY lines of the Dockerfile.
'use strict'

const fixed = [
  'LICENSE','TRADEMARKS.md','packages/ui/LICENSE',
  'integrations/honcho/LICENSE','integrations/honcho/README.md',
  '.dockerignore','Dockerfile.live','Dockerfile.memory','services/memory/run.py','services/memory/search.py','services/memory/requirements.txt','compose.local.yaml','compose.live.yaml','scripts/agent_users.sh','scripts/fetch.sh','scripts/hermes_edits.sh','scripts/local-memory.sh',
  'integrations/claude/package.json','integrations/claude/package-lock.json',
  'integrations/honcho/local_selection.py','integrations/honcho/selection.patch',
  'integrations/channel_buzz.py','integrations/channel_chat.py',
  'integrations/provider_tools.py','integrations/mail_calendar.py','services/local/go.mod',
  'packages/ui/package.json', 'packages/ui/AgentFace.tsx', 'packages/ui/ProviderIcon.tsx', 'packages/ui/theme.css',
  'packages/ui/WorkspaceNav.tsx', 'packages/ui/WorkspaceShell.tsx', 'packages/ui/WorkspaceSwitcher.tsx',
  'packages/ui/shell.css', 'packages/ui/workspace-switcher.css',
  'packages/ui/agent-transfer.ts',
  'apps/web/index.html','apps/web/vite.config.ts','apps/web/package.json','apps/web/package-lock.json','apps/web/tsconfig.json',
]
const wanted = /^(apps\/web\/(src|shared|public|vendor)\/|apps\/desktop\/mac\/src\/(agent-browser|browser|shared\/browser)\/|services\/local\/([^/]+\.(go|py)|apps_[^/]+\.(json|txt)|learned_instructions\.txt)$)/
const test = /(\.test\.tsx?|_test\.go)$|(^|\/)test_[^/]+\.py$/

const runtimeFiles = tracked => [...fixed, ...tracked.filter(file => wanted.test(file) && !test.test(file))]

module.exports = {runtimeFiles, isTest: file => test.test(file)}
