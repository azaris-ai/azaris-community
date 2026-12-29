// A browser opens at most six connections to one address, for all its tabs
// together, and an event stream holds one for as long as it is open. So one
// tab reads the live events for the others, and only a few replies are
// followed at once. The rest stays free for everything else the app asks.

const prefix = 'azaris.community.'
const patience = 2000

// Without locks, as on a plain http address that is not this computer, each
// tab is on its own.
const tabLocks = () => typeof BroadcastChannel === 'undefined' ? undefined : globalThis.navigator?.locks

/** Run `lead` in one tab, and `hear` in the others for each word it says.
 * When that tab closes or stops answering, another takes over. */
export function inOneTab<T>(name: string, signal: AbortSignal, lead: (say: (word: T) => void, signal: AbortSignal) => Promise<void>, hear: (word: T) => void) {
  const locks = tabLocks(), key = prefix + name
  if (!locks) return void lead(() => {}, signal)
  const channel = new BroadcastChannel(key)
  let turn = new AbortController(), leading = false, unanswered: ReturnType<typeof setTimeout> | undefined

  async function compete(steal = false) {
    turn.abort()
    const mine = turn = new AbortController()
    try {
      await locks!.request(key, steal ? { steal } : { signal: mine.signal }, async () => {
        if (mine.signal.aborted) return
        leading = true
        await lead(word => { if (!mine.signal.aborted) channel.postMessage({ word }) }, mine.signal)
        leading = false
      })
    } catch {
      // This tab asked again, or another one took over.
      if (mine !== turn || signal.aborted) return
      leading = false
      void compete()
    }
  }

  // A phone freezes the tabs behind the open one, and a frozen tab keeps its
  // lock. Whoever is being looked at checks that the leader is there.
  function check() {
    if (document.hidden || leading) return
    channel.postMessage({ ask: true })
    clearTimeout(unanswered)
    unanswered = setTimeout(() => { if (!leading) void compete(true) }, patience)
  }
  channel.onmessage = ({ data }) => {
    if (data.ask) { if (leading) channel.postMessage({ here: true }) }
    else if (data.here) clearTimeout(unanswered)
    else hear(data.word)
  }
  document.addEventListener('visibilitychange', check)
  signal.addEventListener('abort', () => {
    turn.abort()
    clearTimeout(unanswered)
    document.removeEventListener('visibilitychange', check)
    channel.close()
  })
  void compete()
  check()
}

const rooms = 3

/** Room to follow a reply, until the returned function gives it back.
 * Undefined while other tabs have all of it. */
export async function takeRoom(): Promise<(() => void) | undefined> {
  const locks = tabLocks()
  if (!locks) return () => {}
  for (let i = 0; i < rooms; i++) {
    const leave = await new Promise<(() => void) | undefined>(resolve => {
      locks.request(prefix + 'reply.' + i, { ifAvailable: true }, lock => lock ? new Promise<void>(done => resolve(done)) : resolve(undefined))
        .catch(() => resolve(undefined))
    })
    if (leave) return leave
  }
}

/** Do something in one tab at a time. */
export async function alone(name: string, work: () => Promise<void>) {
  const locks = tabLocks()
  await (locks ? locks.request(prefix + name, work) : work())
}
