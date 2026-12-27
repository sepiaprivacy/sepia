import type { ReactNode } from 'react'
import { Frame, Headline, Lead, Opening, type FrameProps } from '../ink/Frame'
import type { Scene, Shape } from '../ink/scene'

/**
 * Every screen outside the app itself: register, sign in, invites, and the pages a link from an email opens. The same
 * frame as setup (src/ink/Frame.tsx), so that signing up and setting up are one walk. `shape` is what stands on the ink:
 * an envelope for something that is on its way, a lens for the audit, an empty ring for what is gone or not there. A
 * page with a picture of its own gives a `scene`.
 */
export function AuthShell({ title, quiet, lead, children, shape = 'envelope', scene, ...frame }: { title: string; /** The heading's second line. */ quiet?: string; lead?: ReactNode; children?: ReactNode; shape?: Shape; scene?: Scene } & Pick<FrameProps, 'footer' | 'read' | 'ink' | 'folds' | 'routed'>) {
  return (
    <Frame page={title} scene={scene ?? { kind: 'shape', shape, words: 'legal' }} {...frame}>
      <Opening>
        <Headline text={title} quiet={quiet} small={title.length > 26} />
        {typeof lead === 'string' ? <Lead>{lead}</Lead> : lead}
      </Opening>
      {children}
    </Frame>
  )
}
