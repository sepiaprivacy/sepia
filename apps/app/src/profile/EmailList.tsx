import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AddEmailInput } from '@sepia/contracts'
import { api, queryKeys, useMe, type Me } from '../api'
import { useSession } from '../auth/session'
import { Disclosure } from '../components/Disclosure'
import { Text } from '../components/Text'
import { Button, Chip, Field, Row, Rows } from '../components/ui'
import { useDraft } from '../lib/drafts'
import { haptics } from '../lib/haptics'
import { useLayout } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'

const valid = (s: string) => AddEmailInput.safeParse({ address: s.trim() }).success

/**
 * The email addresses a profile's letters list, with everything a person can do about them: add one (it gets a
 * confirmation link), send the link again, take one off, and put the sign-in email on the list with one tap.
 * Used in setup and in Settings, so both always offer the same controls.
 *
 * `signInOffer`: show "Use my sign-in email". Only for your own profile: a dependent's letters are not about you.
 */
export function EmailList({ signInOffer }: { signInOffer: boolean }) {
  const qc = useQueryClient()
  const { large } = useLayout()
  const session = useSession()
  const me = useMe()
  const emails = me.data?.customer?.knownEmails ?? []
  const signInEmail = (me.data?.user?.email ?? session.email ?? '').toLowerCase()
  const [draft, setDraft] = useDraft('letters-email')
  const [busy, setBusy] = useState<string | null>(null)
  const [sent, setSent] = useState<string | null>(null)
  const done = (next: Me) => {
    qc.setQueryData(queryKeys.me, next)
    void qc.invalidateQueries({ queryKey: queryKeys.firstLetters })
    haptics.success()
  }
  const add = useMutation({
    mutationFn: (address: string) => api.addEmail(address),
    onSuccess: (next) => {
      done(next)
      setDraft('')
    },
  })
  const remove = useMutation({ mutationFn: (address: string) => api.removeEmail(address), onMutate: setBusy, onSuccess: done, onSettled: () => setBusy(null) })
  // Which confirmed addresses letters list. One left out stays on the profile, and no broker is told it.
  const inLetters = useMutation({ mutationFn: (v: { address: string; letters: boolean }) => api.setEmailLetters(v.address, v.letters), onMutate: (v) => setBusy(v.address), onSuccess: done, onSettled: () => setBusy(null) })
  const resend = useMutation({
    mutationFn: (address: string) => api.resendEmail(address),
    onMutate: setBusy,
    onSuccess: (next, address) => {
      done(next)
      setSent(address)
    },
    onSettled: () => setBusy(null),
  })
  const duplicate = emails.some((e) => e.address === draft.trim().toLowerCase())
  const canAdd = valid(draft) && !duplicate && !add.isPending
  const offerSignIn = signInOffer && !!signInEmail && !emails.some((e) => e.address === signInEmail)
  const error = [remove.error, resend.error, inLetters.error].find((e) => e instanceof Error) as Error | undefined

  return (
    <View style={{ gap: space.xl }}>
      {emails.length || offerSignIn ? (
        <Rows>
          {emails.map((e, i) => {
            const isSignIn = signInOffer && e.address === signInEmail
            const chip = <Chip label={!e.verifiedAt ? 'Not confirmed' : e.letters === false ? 'Left out' : 'In letters'} tone={!e.verifiedAt ? 'warn' : e.letters === false ? 'neutral' : 'good'} />
            return (
              <Row
                key={e.address}
                label={e.address}
                selectable
                last={i === emails.length - 1 && !offerSignIn}
                detail={
                  e.verifiedAt
                    ? e.letters === false
                      ? `${isSignIn ? 'Your sign-in email' : 'Confirmed'}. No broker is told it.`
                      : isSignIn
                        ? 'Your sign-in email. Listed in your letters.'
                        : 'Confirmed. Listed in letters.'
                    : sent === e.address
                      ? 'A new confirmation link is on its way. Check that inbox.'
                      : 'Not in letters yet: open the confirmation link we sent to this address.'
                }
                trailing={large ? undefined : <View style={{ paddingTop: 4 }}>{chip}</View>}
              >
                {large ? chip : null}
                <View style={{ flexDirection: 'row', gap: space.xl, flexWrap: 'wrap', marginTop: -space.sm, marginBottom: -space.sm }}>
                  {!e.verifiedAt ? <TextAction label="Send the link again" busy={busy === e.address && resend.isPending} disabled={!!busy} onPress={() => resend.mutate(e.address)} /> : null}
                  {e.verifiedAt ? <TextAction label={e.letters === false ? 'Put in letters' : 'Leave out of letters'} busy={busy === e.address && inLetters.isPending} disabled={!!busy} onPress={() => inLetters.mutate({ address: e.address, letters: e.letters === false })} /> : null}
                  <TextAction label="Remove" accessibilityLabel={`Remove ${e.address}`} busy={busy === e.address && remove.isPending} disabled={!!busy} onPress={() => remove.mutate(e.address)} />
                </View>
              </Row>
            )
          })}
          {offerSignIn ? (
            <Row
              role="button"
              label={`List ${signInEmail}`}
              detail="Your sign-in email is not in your letters unless you add it. No confirmation needed."
              value={add.isPending ? 'Adding' : 'Add'}
              accessibilityLabel={`List my sign-in email ${signInEmail} in my letters`}
              onPress={() => (add.isPending ? undefined : add.mutate(signInEmail))}
              last
            />
          ) : null}
        </Rows>
      ) : null}
      {error ? (
        <Text variant="caption" tone="danger" role="alert">
          {error.message}
        </Text>
      ) : null}

      <View style={{ gap: space.md }}>
        <Field
          label={emails.length || offerSignIn ? 'Add another email' : 'Email address'}
          value={draft}
          onChangeText={setDraft}
          onSubmitEditing={() => canAdd && add.mutate(draft.trim())}
          placeholder="name@example.com"
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete="email"
          textContentType="emailAddress"
          autoCorrect={false}
          error={duplicate ? 'Already added.' : add.error instanceof Error ? add.error.message : null}
        />
        <Disclosure field="emails" />
        <Button label="Add and send confirmation" variant="secondary" disabled={!canAdd} loading={add.isPending} onPress={() => add.mutate(draft.trim())} style={{ alignSelf: 'flex-start' }} />
      </View>
    </View>
  )
}

/** A small thing to do to the line above it: underlined words, not one more button. */
function TextAction({ label, onPress, busy, disabled, accessibilityLabel }: { label: string; onPress: () => void; busy: boolean; disabled: boolean; accessibilityLabel?: string }) {
  return (
    <Pressable role="button" accessibilityLabel={accessibilityLabel ?? label} aria-busy={busy} disabled={disabled} onPress={onPress} style={{ minHeight: 44, justifyContent: 'center', opacity: disabled ? 0.5 : 1 }}>
      <Text variant="caption" style={{ textDecorationLine: 'underline' }}>
        {label}
      </Text>
    </Pressable>
  )
}
