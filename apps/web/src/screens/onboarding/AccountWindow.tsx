import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/app/_components/ui/dialog'
import { SetupFoot, StepButton, StepNote } from '@/app/_components/onboarding/step-chrome'
import { useAccount } from '../../app/account'
import { useSignIn } from '../settings/AccountCard'

/** The last window of the setup. Skipping it changes nothing. */
export function AccountWindow({ step, steps, onNext }: { step: number; steps: number; onNext: () => void }) {
  const email = useAccount()?.email
  const { url, busy, go } = useSignIn()
  return <Dialog open onOpenChange={open => !open && onNext()}>
    <DialogContent animated={false} className="flex w-full max-w-lg flex-col">
      <DialogHeader>
        <DialogTitle className="text-xl font-semibold tracking-tight">{email ? 'You’re signed in' : 'Create a free account?'}</DialogTitle>
        <DialogDescription>{email ? email : 'It’s optional. Azaris works the same without one.'}</DialogDescription>
      </DialogHeader>
      {!email && <div className="mt-5 space-y-4">
        <ul className="list-disc space-y-1.5 pl-5 text-[13px] leading-5 text-muted-foreground">
          <li>Move to Azaris Cloud later without signing up again.</li>
          <li>Your agents, chats, files and keys stay on this computer.</li>
          <li>We see your email address and that you use the app, not what you do in it.</li>
        </ul>
        <StepButton busy={busy} onClick={() => void go()} className="max-w-none">Create account or sign in</StepButton>
        {url && <StepNote>Finish in your browser. Nothing opened? <a className="text-foreground underline underline-offset-2" href={url} target="_blank" rel="noopener noreferrer">Open the sign-in page</a></StepNote>}
      </div>}
      <SetupFoot step={step} steps={steps} connected={!!email} last onNext={onNext} className="mt-5 border-t border-border/50 pt-4"/>
    </DialogContent>
  </Dialog>
}
