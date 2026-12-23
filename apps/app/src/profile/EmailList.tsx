import { useState } from 'react'
import { Pressable, View } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AddEmailInput } from '@sepia/contracts'
import { api, queryKeys, useMe, type Me } from '../api'
import { useSession } from '../auth/session'
import { Disclosure } from '../components/Disclosure'
import { Text } from '../components/Text'
import { Button, Field } from '../components/ui'
import { haptics } from '../lib/haptics'
import { useTheme } from '../theme/ThemeProvider'
import { radius, space } from '../theme/tokens'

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
    <View style={{ gap: space.md }}>
      {emails.length ? (
        <View style={{ gap: space.sm }}>
          {emails.map((e) => {
            const isSignIn = signInOffer && e.address === signInEmail
            return (
              <View key={e.address} style={{ padding: space.md, paddingHorizontal: space.lg, borderRadius: radius.md, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, gap: space.sm }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
                  {/* The tick means "in your letters", so an address left out of them does not carry it. */}
                  <Ionicons name={!e.verifiedAt ? 'time-outline' : e.letters === false ? 'remove-circle-outline' : 'checkmark-circle'} size={22} color={!e.verifiedAt ? c.warn : e.letters === false ? c.faint : c.group.removed} />
                  <View style={{ flex: 1 }}>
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
                  </View>
                </View>
                <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' }}>
                  {!e.verifiedAt ? <Button label="Send the link again" size="sm" variant="secondary" icon="mail-outline" loading={busy === e.address && resend.isPending} disabled={!!busy} onPress={() => resend.mutate(e.address)} /> : null}
                  {e.verifiedAt ? (
                    <Button
                      label={e.letters === false ? 'Put in letters' : 'Leave out of letters'}
                      size="sm"
                      variant="ghost"
                      loading={busy === e.address && inLetters.isPending}
                      disabled={!!busy}
                      onPress={() => inLetters.mutate({ address: e.address, letters: e.letters === false })}
                    />
                  ) : null}
                  <Button label="Remove" size="sm" variant="ghost" icon="close" accessibilityLabel={`Remove ${e.address}`} loading={busy === e.address && remove.isPending} disabled={!!busy} onPress={() => remove.mutate(e.address)} />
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
          style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, paddingHorizontal: space.lg, borderRadius: radius.md, borderWidth: 1, borderStyle: 'dashed', borderColor: c.lineStrong, backgroundColor: pressed || hovered ? c.sunken : 'transparent' })}
        >
          <Ionicons name="add-circle-outline" size={22} color={c.brand} />
          <View style={{ flex: 1 }}>
            <Text variant="bodyStrong" numberOfLines={1}>
              List {signInEmail}
            </Text>
            <Text variant="caption" tone="muted">
              Your sign-in email is not in your letters unless you add it. No confirmation needed.
            </Text>
          </View>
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
        <Button label="Add and send confirmation" icon="add" variant="secondary" size="sm" disabled={!canAdd} loading={add.isPending} onPress={() => add.mutate(draft.trim())} style={{ alignSelf: 'flex-start' }} />
      </View>
    </View>
  )
}
