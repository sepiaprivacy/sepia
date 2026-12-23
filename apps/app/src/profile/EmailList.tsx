import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AddEmailInput } from '@sepia/contracts'
import { api, queryKeys, useMe, type Me } from '../api'
import { useSession } from '../auth/session'
import { Disclosure } from '../components/Disclosure'
import { Text } from '../components/Text'
import { Button, Field } from '../components/ui'
import { haptics } from '../lib/haptics'
import { useTheme } from '../theme/ThemeProvider'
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
  const { c } = useTheme()
  const qc = useQueryClient()
  const session = useSession()
  const me = useMe()
  const emails = me.data?.customer?.knownEmails ?? []
  const signInEmail = (me.data?.user?.email ?? session.email ?? '').toLowerCase()
  const [draft, setDraft] = useState('')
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
      {emails.length ? (
        <View style={{ borderBottomWidth: 1, borderBottomColor: c.line }}>
          {emails.map((e) => {
            const isSignIn = signInOffer && e.address === signInEmail
            return (
              <View key={e.address} style={{ paddingTop: space.md, paddingBottom: space.xs, borderTopWidth: 1, borderTopColor: c.line }}>
                <Text variant="bodyStrong" numberOfLines={1} selectable>
                  {e.address}
                </Text>
                <Text variant="caption" tone="muted">
                  {e.verifiedAt
                    ? e.letters === false
                      ? `${isSignIn ? 'Your sign-in email' : 'Confirmed'} · not in letters, so no broker is told it`
                      : isSignIn
                        ? 'Your sign-in email · listed in your letters'
                        : 'Confirmed · listed in letters'
                    : sent === e.address
                      ? 'A new confirmation link is on its way. Check that inbox.'
                      : 'Not in letters yet: open the confirmation link we sent to this address'}
                </Text>
                <View style={{ flexDirection: 'row', columnGap: space.xl, flexWrap: 'wrap' }}>
                  {!e.verifiedAt ? <RowAction label="Send the link again" busy={busy === e.address && resend.isPending} disabled={!!busy} onPress={() => resend.mutate(e.address)} /> : null}
                  {e.verifiedAt ? (
                    <RowAction
                      label={e.letters === false ? 'Put in letters' : 'Leave out of letters'}
                      busy={busy === e.address && inLetters.isPending}
                      disabled={!!busy}
                      onPress={() => inLetters.mutate({ address: e.address, letters: e.letters === false })}
                    />
                  ) : null}
                  <RowAction label="Remove" hint={`Remove ${e.address}`} busy={busy === e.address && remove.isPending} disabled={!!busy} onPress={() => remove.mutate(e.address)} />
                </View>
              </View>
            )
          })}
        </View>
      ) : null}
      {error ? (
        <Text variant="caption" tone="danger" role="alert">
          {error.message}
        </Text>
      ) : null}

      {offerSignIn ? (
        <Pressable
          role="button"
          accessibilityLabel={`List my sign-in email ${signInEmail} in my letters`}
          disabled={add.isPending}
          onPress={() => add.mutate(signInEmail)}
          style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: 'row', alignItems: 'center', gap: space.lg, paddingVertical: space.md, borderTopWidth: 1, borderBottomWidth: 1, borderColor: c.line, backgroundColor: pressed || hovered ? c.sunken : 'transparent' })}
        >
          <View style={{ flex: 1 }}>
            <Text variant="bodyStrong" numberOfLines={1}>
              {signInEmail}
            </Text>
            <Text variant="caption" tone="muted">
              Your sign-in email is not in your letters unless you add it. No confirmation needed.
            </Text>
          </View>
          <Text variant="micro" style={{ fontSize: 13, textDecorationLine: 'underline' }}>
            Add
          </Text>
        </Pressable>
      ) : null}

      <View style={{ gap: space.sm }}>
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

/** What can be done about one address: quiet text, so the address stays the loudest thing in its row. */
function RowAction({ label, hint, busy, disabled, onPress }: { label: string; hint?: string; busy: boolean; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable role="button" accessibilityLabel={hint ?? label} accessibilityState={{ disabled, busy }} aria-disabled={disabled} disabled={disabled} onPress={onPress} style={{ minHeight: 44, justifyContent: 'center', opacity: disabled && !busy ? 0.42 : 1 }}>
      <Text variant="micro" style={{ textDecorationLine: 'underline' }}>
        {busy ? 'One moment…' : label}
      </Text>
    </Pressable>
  )
}
