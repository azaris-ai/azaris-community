import { useState } from 'react'

// How far the first agent's setup has come. This browser remembers it, so a
// reload goes on where it was. The first steps take the whole page, the last
// three are windows over the app once the agent is up.

export type GuideStep = 'agent' | 'import' | 'model' | 'start'
export type WindowStep = 'channels' | 'tools' | 'account'
export type Step = GuideStep | WindowStep | 'done'
export type Progress = { step: Step }

const key = 'azaris.community.onboarding'
const steps: Step[] = ['agent', 'import', 'model', 'start', 'channels', 'tools', 'account', 'done']

export function readProgress(): Progress | undefined {
  try {
    const step = JSON.parse(localStorage.getItem(key) ?? 'null')?.step
    // An earlier release ended with a first task to pick.
    if (step === 'task') return { step: 'start' }
    if (steps.includes(step)) return { step }
  } catch { /* Start again. */ }
}

export function saveProgress(step: Step) {
  try { localStorage.setItem(key, JSON.stringify({ step })) } catch { /* This tab only. */ }
}

/** The steps with a dot. Bringing an agent over is part of naming it. */
export const dots: Step[] = ['agent', 'model', 'start', 'channels', 'tools', 'account']

const isWindow = (step?: Step): step is WindowStep => step === 'channels' || step === 'tools' || step === 'account'

/** Where to start, or nothing. Only a fresh main agent gets the guided setup,
 * so upgrades and agents that lost their model go straight to the app. */
export function startingStep({ managed, configured, agentId, used }: {
  managed: boolean; configured: boolean; agentId: string; used: boolean
}): GuideStep | undefined {
  if (!managed || agentId !== 'default') return
  const step = readProgress()?.step
  if (step === 'done' || isWindow(step)) return
  // The model can become ready while its sign-in page is still open elsewhere.
  if (step) return configured && step === 'model' ? 'start' : !configured && step === 'start' ? 'model' : step
  return configured || used ? undefined : 'agent'
}

/** The window to show over the app, and the way to the next one. */
export function useWindowStep() {
  const [step, setStep] = useState(() => readProgress()?.step)
  return [isWindow(step) ? step : undefined, (next: Step) => { saveProgress(next); setStep(next) }] as const
}
