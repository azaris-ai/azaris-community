import { toast, type ToastInput } from '../../../ui/Toast'

type Input = { title: string; description?: string } & Pick<ToastInput, 'action' | 'duration'>
const show = ({ description, ...rest }: Input) => { toast({ ...rest, text: description }) }
export const useToast = () => show
