export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export const efforts: { value: Effort; label: string; hint: string }[] = [
  { value: 'low', label: 'Low', hint: 'Quickest, for simple asks' },
  { value: 'medium', label: 'Medium', hint: 'The default' },
  { value: 'high', label: 'High', hint: 'Thinks longer on hard work' },
  { value: 'xhigh', label: 'Extra high', hint: 'Deepest, slowest' },
  { value: 'max', label: 'Max', hint: 'Everything the model has' },
]

export const isEffort = (value: unknown): value is Effort => efforts.some(e => e.value === value)
export const effortLabel = (value: Effort) => efforts.find(e => e.value === value)!.label
/** An agent without a setting of its own thinks at Medium. */
export const agentEffort = (saved?: string): Effort => isEffort(saved) ? saved : 'medium'
/** Max appears only for a model that has it, or while it is chosen. */
export const offeredEfforts = (max: boolean, current: Effort) =>
  efforts.filter(e => e.value !== 'max' || max || current === 'max')

// A brain that gains folds as the effort rises.
const outline = [
  'M12 5.2C11 3.6 8.4 3.4 7.2 4.8 5.5 4.9 4.3 6.3 4.5 8 3.2 8.8 2.8 10.5 3.6 11.8c-.9 1.2-.8 2.9.3 3.9-.2 1.7 1 3.2 2.6 3.4.6 1.5 2.3 2.2 3.8 1.6.6.3 1.2.3 1.7 0',
  'M12 5.2c1-1.6 3.6-1.8 4.8-.4 1.7.1 2.9 1.5 2.7 3.2 1.3.8 1.7 2.5.9 3.8.9 1.2.8 2.9-.3 3.9.2 1.7-1 3.2-2.6 3.4-.6 1.5-2.3 2.2-3.8 1.6-.6.3-1.2.3-1.7 0',
  'M12 5.2v15.5',
]
const folds = [
  ['M4.5 8c1.4.1 2.6 1 2.9 2.4M19.5 8c-1.4.1-2.6 1-2.9 2.4'],
  ['M3.9 15.7c1.3-.9 3-.8 4.1.3M20.1 15.7c-1.3-.9-3-.8-4.1.3'],
  ['M7.2 4.8c.6.6.9 1.4.8 2.3M16.8 4.8c-.6.6-.9 1.4-.8 2.3M6.5 19.1c.3-1 1-1.7 2-2M17.5 19.1c-.3-1-1-1.7-2-2'],
  ['M8.6 12.6h1.6M15.4 12.6h-1.6', 'M20.5 3.5l-.6 1.4M22 5.6l-1.5.2M3.5 3.5l.6 1.4M2 5.6l1.5.2'],
]

export function EffortIcon({ effort, size = 16 }: { effort: Effort; size?: number }) {
  const level = efforts.findIndex(e => e.value === effort)
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    {[...outline, ...folds.slice(0, level).flat()].map(d => <path key={d} d={d}/>)}
  </svg>
}
