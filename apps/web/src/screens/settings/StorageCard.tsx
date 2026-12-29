import { useEffect, useState } from 'react'
import { StoragePanel } from '@/app/app/settings/agent/storage-panel'
import { SettingsSection } from '@/app/app/settings/section'
import type { Agent } from '../../api/types'
import { ApiError, get, post } from '../../api/client'

type Room = { available: boolean; agents: number; total: number; free: number }
type Scan = Room & { mine: number; caches: number; items: { path: string; size: number; dir: boolean }[]; more?: boolean }

const path = '/api/agent/storage'

/** How full the disk is, what fills it, and how to free some of it. */
export function StorageCard({ agent: { id, name } }: { agent: Agent }) {
  const [room, setRoom] = useState<Room>()
  const [scan, setScan] = useState<Scan>()
  const [failed, setFailed] = useState('')
  const [checking, setChecking] = useState(true)

  // How much room there is answers at once. What fills it takes a walk
  // through every folder.
  async function check(signal?: AbortSignal) {
    setChecking(true)
    setFailed('')
    void get<Room>(path + '?quick=1', { agent: id, signal }).then(setRoom, () => {})
    try { setScan(await get<Scan>(path, { agent: id, signal })) }
    catch (e) {
      if (signal?.aborted) return
      setFailed(e instanceof ApiError && e.status === 503 ? e.message : 'Couldn’t check the disk right now. Try again in a minute.')
    }
    setChecking(false)
  }
  useEffect(() => {
    const controller = new AbortController()
    void check(controller.signal)
    return () => controller.abort()
  }, [id])

  async function free(body: object) {
    const { freed } = await post<{ freed: number }>(path, body, { agent: id })
    void check()
    return freed
  }
  const disk = scan ?? room
  if (disk && !disk.available) return <SettingsSection title="Storage"><p className="text-[13px] text-muted-foreground">{name}’s files aren’t on a disk that Azaris can check in this setup.</p></SettingsSection>
  return <StoragePanel agentName={name} agents={disk?.agents ?? 1} measuring={!disk && checking} scanning={checking} problem={failed}
    disk={disk && { used_bytes: disk.total - disk.free, total_bytes: disk.total, avail_bytes: disk.free }}
    found={scan && { caches_bytes: scan.caches, items: scan.items.map(item => ({ path: item.path, display: item.path, agent_name: name, bytes: item.size, kind: item.dir ? 'dir' : 'file' })) }}
    onCheck={() => void check()} clearCaches={() => free({ action: 'clearCaches' })} remove={item => free({ action: 'delete', path: item.path })}/>
}
