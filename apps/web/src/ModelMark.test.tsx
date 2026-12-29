import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { GENERIC_MODEL_MARKS, ModelMark } from './ModelMark'

it('uses local brand artwork for key and subscription connections', () => {
  for (const [id, file] of Object.entries({
    chatgpt: 'openai', openai: 'openai', anthropic: 'claude', supergrok: 'xai',
    xai: 'xai', openrouter: 'openrouter', ollama: 'ollama',
  })) {
    const html = renderToStaticMarkup(<ModelMark provider={id} badge/>)
    expect(html).toContain('data-brand="' + file + '"')
    expect(html).toContain('src="/model-vendors/' + file + '.svg"')
    expect(html).toContain('alt=""')
    if (GENERIC_MODEL_MARKS) {
      expect(html).toContain('data-ink="generic"')
      expect(html).toContain('data-generic=""')
    }
    expect(readFileSync(new URL('../public/model-vendors/' + file + '.svg', import.meta.url), 'utf8')).toContain('<svg')
  }
})

it('shows the model vendor in chat and never requests an address from a model ID', () => {
  const render = (model: string) => renderToStaticMarkup(<ModelMark provider="openrouter" model={model} size={14}/>)
  expect(render('anthropic/claude')).toContain('/model-vendors/claude.svg')
  expect(render('google/gemini')).toContain('/model-vendors/gemini-color.svg')
  expect(render('https://example.invalid')).toContain('/model-vendors/openrouter.svg')
  expect(render('constructor/model')).not.toContain('constructor')
  expect(renderToStaticMarkup(<ModelMark provider="custom"/>)).not.toContain('<img')
})
