import type { ButtonHTMLAttributes } from 'react'

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'outline' | 'secondary' | 'ghost' | 'destructive' | 'link'
  size?: 'default' | 'xs' | 'sm' | 'lg' | 'icon' | 'icon-sm' | 'icon-lg'
}

/** The same classes for something that must be a link. */
export const buttonClass = (variant: ButtonProps['variant'] = 'default', size: ButtonProps['size'] = 'default') =>
  `ui-button ui-button-${variant} ui-button-size-${size}`

export function Button({ variant, size, className = '', type = 'button', ...rest }: ButtonProps) {
  return <button type={type} className={buttonClass(variant, size) + (className && ' ' + className)} {...rest}/>
}
