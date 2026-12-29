import { VendorMark as Mark } from '../../../ModelMark'

export const VendorMark = ({ vendor, small }: { vendor: string; small?: boolean }) => <Mark vendor={vendor} size={small ? 14 : 20}/>
