import { useEffect, useState } from 'react'
import { Blocks, Brain, Monitor, Moon, Smartphone, X } from 'lucide-react'
import { Button } from '@/app/_components/ui/button'
import { Dialog, DialogContent } from '@/app/_components/ui/dialog'
import { Skeleton } from '@/app/_components/ui/skeleton'
import { useAccount } from '../../app/account'
import { desktop, type CloudOffer } from '../../app/desktop'

const mac = () => /Mac/.test(navigator.userAgent)

/** A day from now, such as Jan 3. */
function day(from: number) {
  const date = new Date()
  date.setDate(date.getDate() + from)
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** The days that matter in a trial. Azaris Cloud's checkout says the same. */
const trialDays = (days: number) => [
  { when: 'Today', what: 'Full access, $0' },
  // The reminder goes out the day before, so a one-day trial has none to show.
  ...(days > 1 ? [{ when: day(days - 1), what: 'We email you a reminder' }] : []),
  { when: day(days), what: 'Your plan starts. Cancel before then and you pay nothing.' },
]

/** What Azaris Cloud is and costs, for someone who isn't in it yet. Signing in
 * and paying happen in Cloud, which opens in this window. */
export default function CloudUpgrade({ onClose }: { onClose: () => void }) {
  // Undefined while it is read, null when it couldn't be.
  const [offer, setOffer] = useState<CloudOffer | null>()
  const email = useAccount()?.email
  const here = mac() ? 'Mac' : 'computer'
  useEffect(() => {
    let current = true
    void (desktop()?.cloud?.offer() ?? Promise.resolve(null)).catch(() => null).then(now => { if (current) setOffer(now) })
    return () => { current = false }
  }, [])
  function open(intent: 'signin' | 'signup') {
    onClose()
    desktop()?.cloud?.open(intent).catch(() => { /* The app says what went wrong. */ })
  }
  const points = [
    { icon: Moon, title: 'Always on', text: `Overnight, on weekends, and while your ${here} is asleep.` },
    { icon: Brain, title: 'Memory included', text: 'Your agents remember your business. Nothing to set up.' },
    { icon: Blocks, title: 'Your apps, ready to connect', text: 'Sign in to Gmail, Slack and more. No keys to create.' },
    { icon: Smartphone, title: 'On your phone too', text: 'The same agents and chats, wherever you are.' },
  ]
  return <Dialog open onOpenChange={next => !next && onClose()}>
    <DialogContent className="max-w-3xl p-0" aria-labelledby="cloud-title">
      <div className="grid sm:grid-cols-[1.15fr_1fr]">
        <div className="p-6 sm:p-7">
          <p className="text-[13px] font-medium text-muted-foreground">Azaris Cloud</p>
          <h2 id="cloud-title" className="mt-1.5 max-w-[18ch] text-balance text-[22px] font-semibold leading-7 tracking-tight">Agents that keep working when your {here} is off</h2>
          <ul className="mt-6 space-y-4">
            {points.map(({ icon: Icon, title, text }) => <li key={title} className="flex gap-3">
              <Icon aria-hidden className="mt-0.5 size-4.5 shrink-0 text-muted-foreground"/>
              <div className="text-[13px] leading-5"><p className="font-medium">{title}</p><p className="text-pretty text-muted-foreground">{text}</p></div>
            </li>)}
          </ul>
        </div>
        <div className="flex flex-col border-t border-border bg-foreground/[0.03] p-6 sm:border-l sm:border-t-0 sm:p-7">
          <div className="flex-1" aria-live="polite" aria-busy={offer === undefined}>
            {offer === undefined && <div role="status" aria-label="Loading the price" className="space-y-4">
              <Skeleton className="h-9 w-32 bg-foreground/10"/><Skeleton className="h-4 w-full bg-foreground/10"/><Skeleton className="h-4 w-4/5 bg-foreground/10"/>
            </div>}
            {offer === null && <p className="pr-8 text-[13px] leading-5 text-muted-foreground">The price couldn’t be loaded. You’ll see it in Azaris Cloud before you pay anything.</p>}
            {offer && <>
              <p className="flex items-baseline gap-1.5 pr-8"><span className="text-[32px] font-semibold leading-9 tracking-tight">{offer.price}</span><span className="text-[13px] text-muted-foreground">a {offer.period}</span></p>
              {offer.trialDays ? <ol className="mt-5 space-y-3.5 text-[13px] leading-5">
                {trialDays(offer.trialDays).map(({ when, what }) => <li key={when} className="grid grid-cols-[3.75rem_1fr]">
                  <span className="font-medium">{when}</span><span className="text-muted-foreground">{what}</span>
                </li>)}
              </ol> : <p className="mt-4 text-[13px] leading-5 text-muted-foreground">Cancel any time.</p>}
            </>}
          </div>
          <Button className="mt-6 h-10 w-full rounded-xl" disabled={offer === undefined} onClick={() => open(email ? 'signin' : 'signup')}>
            {offer?.trialDays ? `Start ${offer.trialDays}-day free trial` : offer ? 'Get Azaris Cloud' : 'Continue to Azaris Cloud'}
          </Button>
          {offer?.trialDays && <p className="mt-2 text-center text-[12px] text-muted-foreground">Card required. One free trial per customer.</p>}
          {email
            ? <p className="mt-3 text-center text-[12px] text-muted-foreground [overflow-wrap:anywhere]">Sign in there as {email}.</p>
            : <p className="mt-3 text-center text-[13px] text-muted-foreground">Already have a plan? <button type="button" className="text-foreground underline underline-offset-2" onClick={() => open('signin')}>Sign in</button></p>}
        </div>
      </div>
      <p className="flex items-center gap-2.5 border-t border-border px-6 py-3.5 text-[13px] text-muted-foreground sm:px-7">
        <Monitor aria-hidden className="size-4 shrink-0"/>The agents on this {here} stay here, and stay free.
      </p>
      <button type="button" aria-label="Close" onClick={onClose} className="absolute right-3 top-3 flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"><X className="size-4"/></button>
    </DialogContent>
  </Dialog>
}
