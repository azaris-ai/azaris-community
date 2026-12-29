import { useEffect, useState } from 'react'
import { ChartNoAxesColumn, X } from 'lucide-react'
import { StepNote } from '@/app/_components/onboarding/step-chrome'
import { countShown, turnCount, useCount } from '../app/count'
import { navigate } from '../app/router'
import { toastError } from '../ui'

const switchTo = (on: boolean) => { void turnCount(on).catch(error => toastError('Couldn’t save', error)) }

/** In the first setup step, under everything else. */
export function CountNote() {
  const count = useCount()
  const tell = !!count?.available && !count.never
  useEffect(() => { if (tell && !count.shown) void countShown().catch(() => { /* Then nothing is sent. */ }) }, [tell, count?.shown])
  if (!tell) return null
  return <StepNote className="mt-6 max-w-sm">
    {count.on ? 'Azaris sends us one anonymous message a day so we can count how many are in use. It never includes your name, chats or files. '
      : 'The anonymous daily count is off. '}
    <button type="button" onClick={() => switchTo(!count.on)}>{count.on ? 'Turn it off' : 'Turn it back on'}</button>
  </StepNote>
}

/** Once, for a workspace that was set up before there was a count. */
export function CountBar() {
  const count = useCount()
  // It stays until they answer, though the server knows it was seen.
  const [seen, setSeen] = useState<boolean>()
  useEffect(() => { if (count && seen === undefined) setSeen(count.shown || !count.available || count.never) }, [count, seen])
  if (seen !== false) return null
  function close(then: () => Promise<void>) {
    setSeen(true)
    void then().catch(error => toastError('Couldn’t save', error))
  }
  return <div className="fr-computer fr-count" role="status">
    <ChartNoAxesColumn size={14}/>
    <span>Azaris now sends us one anonymous message a day so we can count how many are in use. It never includes your name, chats or files. <button type="button" onClick={() => { close(countShown); navigate('/app/settings#account') }}>What it sends</button> <button type="button" onClick={() => close(() => turnCount(false))}>Turn it off</button></span>
    <button type="button" aria-label="Got it" onClick={() => close(countShown)}><X size={14}/></button>
  </div>
}
