import { router } from 'expo-router'
import { AuthShell } from '../src/auth/AuthShell'
import { Button } from '../src/components/ui'

/** An address that is not a page: an old waitlist link, or a link with a typing mistake. */
export default function NotFound() {
  return (
    <AuthShell shape="ring" title="This page isn't here." lead="The link may be old, or part of it is missing.">
      <Button label="Open Sepia Privacy" size="lg" onPress={() => router.replace('/')} style={{ alignSelf: 'flex-start' }} />
    </AuthShell>
  )
}
