import { useAgent } from '../../app/store'
import { Review } from './Review'

export default function ReviewScreen() {
  const { id, name } = useAgent()
  return <Review key={id} agent={id} name={name}/>
}
