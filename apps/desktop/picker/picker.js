const statusLine = document.querySelector('[role=status]')
const button = document.querySelector('button[data-mode]')
const mode = button.dataset.mode
const count = document.querySelector('.count')
const cancel = document.querySelector('.cancel')

// Wording only. The main process alone decides which Cloud a link opens.
const search = new URLSearchParams(window.location.search)
if (search.get('cloud') === 'production') document.querySelector('[data-cloud-beta]').remove()
const dockerIncluded = search.get('docker') === 'included'
if (dockerIncluded) document.querySelector('.docker').remove()

const labels = {setup:'Get started', stopped:'Start Azaris', running:'Open Azaris', busy:'Try again', waiting:'Try again', opening:'Setting up…', starting:'Starting…', reopening:'Opening…', updating:'Updating…'}
const hints = {
  setup: (dockerIncluded ? '' : 'Needs Docker Desktop. ')+'The first setup downloads several GB and can take a while.',
  stopped: 'Azaris isn’t running on this computer.',
  running: 'Azaris is already running on this computer.',
  busy: 'Another app is using port 3212. Close it, then try again.',
  waiting: 'Port 3212 isn’t answering yet. If Azaris is starting, this clears by itself.',
  opening: 'This can take several minutes the first time. Keep this window open.',
  starting: 'This can take a few minutes. Keep this window open.',
  reopening: 'Opening your workspace…',
  updating: 'Updating Azaris. This can take several minutes. Keep this window open.',
  repairing: 'Setting up your agents’ computer. This can take several minutes.',
}

let opening = false
let refreshToken = 0
let failed = false
let working = false // Docker is busy, whoever asked for it

function show(state, error) {
  button.dataset.state = state
  button.textContent = error ? 'Try again' : labels[state]
  statusLine.textContent = error || hints[state]
  statusLine.className = error ? 'status error' : 'status'
}

// Buttons and hints for {working, minutes, steps, quiet, canStop} from the main process.
function showWork(now) {
  working = true
  lock(true)
  const state = {setup:'opening', start:'starting', update:'updating', computer:'repairing'}[now.working] || 'opening'
  if (button.dataset.state !== state) show(state)
  button.textContent = labels[state] || labels.opening
  count.hidden = false
  count.textContent = [now.minutes ? now.minutes+' min so far' : 'Just started', now.steps && now.steps+(now.steps === 1 ? ' step done' : ' steps done'), now.quiet && 'waiting for a download']
    .filter(Boolean).join(' · ')
  cancel.hidden = !now.canStop
}

function lock(on) {
  button.disabled = on
  if (on) button.setAttribute('aria-busy', 'true')
  else button.removeAttribute('aria-busy')
}

function workOver() {
  working = false
  count.hidden = cancel.hidden = true
}

function clean(raw) {
  return String(raw || '')
    .replace(/^(?:Error invoking remote method '[^']+':\s*)+/i, '')
    .replace(/^Error:\s*/i, '')
    .trim() || 'Azaris could not start. Quit the app and try again.'
}

async function refresh() {
  if (document.hidden) return
  const token = ++refreshToken
  let state
  try {
    const found = await window.workspaces.check(mode)
    if (found?.working) return token === refreshToken ? showWork(found) : undefined
    state = ['running', 'waiting', 'stopped'].includes(found) ? found : 'setup'
  } catch {
    state = 'busy'
  }
  if (token !== refreshToken) return
  if (working) {
    workOver()
    lock(opening)
  }
  if (opening) return
  // Keep a failure on screen until the workspace is actually running.
  if (failed && state !== 'running') return
  failed = false
  show(state)
}

button.onclick = async () => {
  if (opening || working) return
  opening = true
  refreshToken++
  failed = false
  show({running:'reopening', stopped:'starting'}[button.dataset.state] || 'opening')
  lock(true)
  let error
  try {
    const result = await window.workspaces.open(mode)
    if (result?.error) error = clean(result.error)
  } catch (err) {
    error = clean(err?.message)
  }
  opening = false
  refreshToken++
  workOver()
  lock(false)
  failed = Boolean(error)
  show('setup', error)
  if (!document.hidden) button.focus()
  void refresh()
}

window.addEventListener('focus', refresh)
document.addEventListener('visibilitychange', refresh)
cancel.onclick = () => {
  cancel.hidden = true
  void window.workspaces.cancel(mode)
}
setInterval(refresh, 5000)
show('setup')
refresh()
