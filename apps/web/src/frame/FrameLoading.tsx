import { Skeleton } from '@/app/_components/ui/skeleton'
import { sidebarLayout } from '../app/preferences'
import { useNarrow } from '../app/useNarrow'

const Rows = ({ face, name = true }: { face: string; name?: boolean }) => <>{[96, 72, 118, 84].map(width =>
  <div key={width} className="flex items-center gap-2.5 px-4.5 py-2">
    <Skeleton className={'shrink-0 rounded-xl ' + face}/>{name && <Skeleton className="h-3" style={{ width }}/>}
  </div>)}</>
const Bar = () => <div className="h-14 shrink-0 border-b border-border"/>

/** The frame's own shape while the first answer is on its way. */
export function FrameLoading() {
  const layout = sidebarLayout()
  if (useNarrow()) return <div className="tw h-full" role="status" aria-label="Loading"><div className="h-28"/><Rows face="size-10"/></div>
  return <div className="tw flex h-full" role="status" aria-label="Loading">
    {layout === 'rail' ? <div className="w-[76px] shrink-0 border-r border-border bg-card pt-2.5"><Rows face="size-8" name={false}/></div>
      : <div className={'shrink-0 border-r border-border bg-card ' + (layout === 'tree' ? 'w-72' : 'w-52')}><Bar/><Rows face={layout === 'tree' ? 'size-6' : 'size-7'}/></div>}
    {layout !== 'tree' && <div className={'shrink-0 border-r border-border bg-card ' + (layout === 'rail' ? 'w-[244px]' : 'w-[272px]')}><Bar/></div>}
    <div className="min-w-0 flex-1"><Bar/></div>
  </div>
}
