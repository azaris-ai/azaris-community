import { Page } from '../../../screens/conversation/Page'
import type { HtmlRender } from './agent-media'

/** A page the agent wrote into its reply, in this app's own sealed frame. */
export const HtmlRenderFrame = ({ render }: { agentId: string; render: HtmlRender }) => <Page page={render}/>
