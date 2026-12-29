import { useEffect, useState } from 'react'
import { TriangleAlert, X } from 'lucide-react'
import { useStatus } from '../app/store'

/** Commands and files are off: the agents' computer didn't come up. */
export function ComputerNotice() {
  const trouble = useStatus()?.computer
  const [hidden, setHidden] = useState(false)
  useEffect(() => { if (!trouble) setHidden(false) }, [trouble])
  if (!trouble || hidden) return null
  return <div className="fr-computer" role="status">
    <TriangleAlert size={14}/>
    <span>{trouble}</span>
    <button type="button" aria-label="Dismiss" onClick={() => setHidden(true)}><X size={14}/></button>
  </div>
}
