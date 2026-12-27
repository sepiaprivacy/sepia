import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { Redirect, router, useLocalSearchParams } from 'expo-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AcceptInviteInput } from '@sepia/contracts'
import { api, ApiError, queryKeys } from '../src/api'
import { AuthForm } from '../src/auth/AuthForm'
import { AuthShell } from '../src/auth/AuthShell'
import { billingKeys } from '../src/billing/useBilling'
import { memory } from '../src/auth/memory'
import { useSession } from '../src/auth/session'
import { Text } from '../src/components/Text'
import { Button, Loading, Notice } from '../src/components/ui'
import { OnPaper } from '../src/ink/Frame'
import { familiesEnabled } from '../src/lib/config'
import { haptics } from '../src/lib/haptics'
import { useProfile } from '../src/profile/ProfileProvider'
import { space } from '../src/theme/tokens'
import { useWaitlistClosed } from '../src/waitlist'

/**
 * /invite?token=… from an invite email. Signed out: register (or sign in), then come back here. Signed in: accept,
 * and land in the household. Accepting is explicit because it shares your progress totals with the household.
 */
export default function Invite() {
  const { token = '' } = useLocalSearchParams<{ token?: string }>()
  const session = useSession()
  const qc = useQueryClient()
  const { household, switchTo } = useProfile()
  const closed = useWaitlistClosed()
  const [mode, setMode] = useState<'register' | 'signIn'>('register')
  const path = `/invite?token=${encodeURIComponent(token)}`
  const valid = AcceptInviteInput.safeParse({ token }).success

  useEffect(() => {
    if (valid && session.status === 'signedOut') void memory.setReturnTo(path)
    if (session.hasAccount) setMode('signIn')
  }, [valid, session.status, session.hasAccount, path])

  const accept = useMutation({
    mutationFn: () => api.acceptInvite(token),
    onSuccess: async (h) => {
      haptics.success()
      await memory.setReturnTo(null)
      await switchTo(null)
      qc.setQueryData(queryKeys.household, h)
      // Setup asks for the plan next, and it is on now.
      await qc.invalidateQueries({ queryKey: billingKeys.status })
      router.replace({ pathname: '/people', params: { joined: '1' } })
    },
  })

  if (!familiesEnabled) return <Redirect href="/" />
  if (session.status === 'loading') {
    return (
      <OnPaper>
        <Loading />
      </OnPaper>
    )
  }

  if (!valid) {
    return (
      <AuthShell shape="torn" title="This invite link" quiet="is incomplete." lead="Open the link from the invite email again, or ask the person who invited you to send a new one." footer={<Button label="Open Sepia Privacy" size="lg" onPress={() => router.replace('/')} />} />
    )
  }

  // Sign-ups are closed: a new account cannot be created yet, so say so rather than send a link that never arrives.
  if (session.status === 'signedOut' && closed && mode === 'register') {
    return (
      <AuthShell
        title="This invite"
        quiet="has to wait."
        lead="Sepia Privacy isn't open to new accounts yet, so this invite can't be accepted today. We plan to open in early 2027. Join the waitlist and we plan to email you once when sign-ups open; then ask for a fresh invite."
        footer={
          <>
            <Button label="Join the waitlist" size="lg" onPress={() => router.push('/register')} />
            <Button label="I already have an account" size="lg" variant="ghost" onPress={() => setMode('signIn')} />
          </>
        }
      >
        <Privacy />
      </AuthShell>
    )
  }

  if (session.status === 'signedOut') {
    return (
      <AuthForm
        mode={mode}
        title="Join a household"
        quiet="on Sepia Privacy."
        lead={mode === 'register' ? 'There is a place for you on their plan. Create your account to accept: you get your own agent and your own private dashboard.' : 'Sign in to accept the invite.'}
        note={<Privacy />}
        next={path}
        onSwitchMode={() => setMode(mode === 'register' ? 'signIn' : 'register')}
      />
    )
  }

  const error = accept.error
  const already = error instanceof ApiError && error.status === 409
  return (
    <AuthShell
      title="Join"
      quiet="the household?"
      lead={`You're signed in as ${session.email}. Accept to join the household that invited you. You then have a place on its plan.`}
      footer={
        <>
          <Button label="Accept and join" size="lg" loading={accept.isPending} onPress={() => accept.mutate()} />
          <Button
            label="Not now"
            size="lg"
            variant="ghost"
            onPress={() => {
              void memory.setReturnTo(null)
              router.replace('/')
            }}
          />
        </>
      }
    >
      <View style={{ gap: space.md }}>
        <Text variant="bodyStrong">What the household can see</Text>
        <Text tone="muted">The owner and admins see your name and your progress totals: how many companies were written to, how many requests are closed, and how many things need you.</Text>
        <Text tone="muted">They never see your letters, replies, emails, mailbox or tasks. You sign your own authorization, and you can leave at any time.</Text>
      </View>
      {error ? (
        <Notice tone="danger" icon="alert-circle-outline" action={already && household ? <Button label="Open my household" size="sm" variant="secondary" onPress={() => router.replace('/people')} /> : undefined}>
          {error instanceof Error ? error.message : 'Could not accept the invite.'}
        </Notice>
      ) : null}
    </AuthShell>
  )
}

function Privacy() {
  return (
    <Text variant="callout" tone="muted" center>
      Your data stays yours. The household's owner and admins see your name and totals, never your letters or emails.
    </Text>
  )
}
