import type { ReactNode } from 'react'
import { Panel } from '../components/Screen'
import { margin } from '../theme/tokens'

/** On a phone, a proof laid into the page from edge to edge: what has to be seen before the answers that stand under it. */
export const OnInk = ({ children }: { children: ReactNode }) => <Panel style={{ marginHorizontal: -margin.phone, padding: margin.phone, paddingTop: 22, paddingBottom: 26 }}>{children}</Panel>
