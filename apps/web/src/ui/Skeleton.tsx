import type { CSSProperties, ReactNode } from 'react'

/** One grey block of a page that is still loading. */
export const Skeleton = ({ className = '', style }: { className?: string; style?: CSSProperties }) =>
  <div aria-hidden style={style} className={'ui-skeleton ' + className}/>

/** The blocks together. Screen readers hear the label instead of them. */
export const SkeletonPage = ({ label, className, children }: { label: string; className?: string; children: ReactNode }) =>
  <div role="status" aria-label={label} className={className}>{children}</div>

const widths = [92, 68, 80, 44, 86, 58]

export function SkeletonLines({ count = 3, label, className = '' }: { count?: number; label: string; className?: string }) {
  return <SkeletonPage label={label} className={'ui-skeleton-lines ' + className}>
    {Array.from({ length: count }, (_, i) => <Skeleton key={i} style={{ height: 12, width: widths[i % widths.length] + '%' }}/>)}
  </SkeletonPage>
}
