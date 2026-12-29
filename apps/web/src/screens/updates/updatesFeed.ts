// What /api/updates sends.

export type Update = {
  id: string
  title: string
  text: string
  at: number
  read: boolean
  kind?: 'routine'
  /** The routine it came from. */
  routine?: string
}
export type UpdateList = { updates: Update[]; unread: number }
