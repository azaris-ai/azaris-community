import { TimeZonePanel } from '@/app/app/settings/time-zone-panel'
import type { AccountTimeZone } from '@/lib/zones'
import { browserZone, captureZone, followBrowsers, ownerNow, saveOwner, type Owner } from '../../app/owner'
import { getState } from '../../app/store'

const clock = ({ timeZone, zoneChosen }: Owner): AccountTimeZone =>
  ({ zone: timeZone, chosen: zoneChosen ? timeZone : '', captured: browserZone() || (zoneChosen ? '' : timeZone) })
const read = async () => clock(ownerNow() ?? await captureZone())

/** The clock every agent goes by. */
export function TimeZoneCard() {
  return <TimeZonePanel load={read} save={async zone => {
    const saved = await (zone ? saveOwner({ timeZone: zone }) : followBrowsers())
    const { agents } = getState(), stopped = agents.filter(a => a.status === 'stopped').length
    return { ...clock(saved), agents: { updating: agents.length - stopped, stopped } }
  }}/>
}
