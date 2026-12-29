import type { ReactNode } from 'react'

export const Shimmer = ({ amber, className = '', children }: { amber?: boolean; className?: string; children: ReactNode }) =>
  <span className={'ui-shimmer' + (amber ? ' ui-shimmer-amber' : '') + (className && ' ' + className)}>{children}</span>
