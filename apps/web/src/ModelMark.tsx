import { Server } from 'lucide-react'
import './model-mark.css'

// Only bundled files are eligible. A provider or model ID is never a URL.
const marks = new Map(Object.entries({
  openai: 'openai', chatgpt: 'openai', anthropic: 'claude', xai: 'xai', supergrok: 'xai',
  'claude-plan': 'claude',
  openrouter: 'openrouter', ollama: 'ollama',
}))
const routed = new Map(Object.entries({
  openai: 'openai', anthropic: 'claude', 'x-ai': 'xai', google: 'gemini-color',
  deepseek: 'deepseek-color', qwen: 'qwen-color', minimax: 'minimax-color',
  mistralai: 'mistral-color', moonshotai: 'moonshot-color', 'z-ai': 'zai',
}))

const byVendor = new Map(Object.entries({
  openai: 'openai', anthropic: 'claude', google: 'gemini-color', xai: 'xai', moonshot: 'moonshot-color', zai: 'zai', qwen: 'qwen-color',
  deepseek: 'deepseek-color', minimax: 'minimax-color', mistral: 'mistral-color', ollama: 'ollama',
}))

export const GENERIC_MODEL_MARKS = false

function Mark({ mark, size }: { mark?: string; size: number }) {
  return mark
    ? <img alt="" aria-hidden="true" width={size} height={size} src={'/model-vendors/' + mark + '.svg'}
        className="az-vendor"
        data-ink={GENERIC_MODEL_MARKS ? 'generic' : mark === 'claude' ? 'clay' : mark.endsWith('-color') ? 'color' : 'mono'}/>
    : <Server size={size} aria-hidden="true"/>
}

/** The company that makes a model, wherever it runs. */
export const VendorMark = ({ vendor, size }: { vendor: string; size: number }) => <Mark mark={byVendor.get(vendor)} size={size}/>

export function ModelMark({ provider, model, size = 20, badge = false }: {
  provider: string; model?: string; size?: number; badge?: boolean
}) {
  const vendor = provider === 'openrouter' && model?.includes('/') ? model.split('/')[0].toLowerCase() : ''
  const mark = routed.get(vendor) ?? marks.get(provider)
  const icon = <Mark mark={mark} size={size}/>
  return badge ? <span className="az-model-icon" data-brand={mark} data-generic={GENERIC_MODEL_MARKS ? '' : undefined}>{icon}</span> : icon
}
