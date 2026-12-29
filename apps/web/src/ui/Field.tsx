import type { InputHTMLAttributes, ReactNode, Ref, TextareaHTMLAttributes } from 'react'

/** A labelled control with an optional hint, or the error in its place. */
export function Field({ label, hint, error, children }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode }) {
  return <label className="ui-field">
    <span className="ui-field-label">{label}</span>
    {children}
    {error ? <span className="ui-field-error" role="alert">{error}</span> : hint && <span className="ui-field-hint">{hint}</span>}
  </label>
}

export const Input = ({ className = '', ...rest }: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) =>
  <input className={'ui-input ' + className} {...rest}/>
export const TextArea = ({ className = '', ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> }) =>
  <textarea className={'ui-input ui-textarea ' + className} {...rest}/>
