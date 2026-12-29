import { useAgent, useStatus } from '../../app/store'
import type { GuideStep } from './firstRun'
import { Onboarding } from './Onboarding'

export default function OnboardingScreen({ step, onDone }: { step: GuideStep; onDone: () => void }) {
  return <Onboarding agent={useAgent()} status={useStatus()!} initial={step} onDone={onDone}/>
}
