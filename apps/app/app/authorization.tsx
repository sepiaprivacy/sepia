import { useState } from 'react'
import { View } from 'react-native'
import { router, Stack } from 'expo-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, ApiError, queryKeys, useAuthorization, useMe } from '../src/api'
import { useAuthGate } from '../src/auth/guard'
import { useConfirm } from '../src/components/Confirm'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { Button, Card, Checkbox, ErrorState, Field, Loading, Notice, SectionTitle } from '../src/components/ui'
import { config } from '../src/lib/config'
import { haptics } from '../src/lib/haptics'
import { longDate, time } from '../src/lib/format'
import { memberFirstName, useProfile } from '../src/profile/ProfileProvider'
import { ViewingBanner } from '../src/profile/ProfileSwitcher'
import { useTheme } from '../src/theme/ThemeProvider'
import { radius, space } from '../src/theme/tokens'

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
const WHAT: Record<'signed' | 'superseded' | 'revoked', string> = { signed: 'Signed', superseded: 'Replaced by a new signature', revoked: 'Withdrawn' }

/**
 * The authorization for the active profile: the exact text that was signed, when and by whom; withdrawing it (which
 * stops all new work, and is recorded); and signing again afterwards.
 */
export default function AuthorizationScreen() {
  const gate = useAuthGate()
  const { c } = useTheme()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const me = useMe(!gate)
  const doc = useAuthorization(!gate)
  const { viewing, activeId } = useProfile()
  const them = activeId && viewing ? memberFirstName(viewing) : null
  const [typed, setTyped] = useState('')
  const [agree, setAgree] = useState(false)

  const revoke = useMutation({
    mutationFn: () => api.revokeAuthorization(),
    onSuccess: (next) => {
      haptics.success()
      qc.setQueryData(queryKeys.me, next)
      void qc.invalidateQueries()
    },
  })
  const sign = useMutation({
    mutationFn: () => api.authorize({ signedName: typed.trim(), agree: true, textHash: doc.data!.textHash }),
    onSuccess: (next) => {
      haptics.success()
      qc.setQueryData(queryKeys.me, next)
      setTyped('')
      setAgree(false)
      void qc.invalidateQueries()
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'authorization_changed') void doc.refetch()
    },
  })

  if (gate) return gate
  if (config.mode === 'self') {
    return (
      <Screen width="column" title="Authorization">
        <Notice>You run Sepia yourself and act for yourself, so there is nothing to sign and nothing to withdraw.</Notice>
        <Button label="Back" variant="secondary" onPress={() => (router.canGoBack() ? router.back() : router.replace('/settings'))} style={{ alignSelf: 'flex-start' }} />
      </Screen>
    )
  }
  const d = doc.data
  const signer = d?.signerName ?? ''
  const matches = !!signer && norm(typed) === norm(signer)
  // A managed adult said stop, from their own link: the API takes no signature until they allow it again.
  const stopped = me.data?.customer?.stoppedByPersonAt != null
  const whose = them ? `${them}'s` : 'your'

  const askRevoke = async () => {
    const ok = await confirm({
      title: 'Withdraw the authorization?',
      message: `Sepia stops at once: no more letters, forms, opt-outs or searches in ${whose} name, and anything queued is cancelled. Letters already sent stay sent, and brokers may still answer them. Everything stays on ${them ? 'the' : 'your'} dashboard. You can sign a new authorization later.`,
      confirmLabel: 'Withdraw it',
      destructive: true,
    })
    if (ok) revoke.mutate()
  }

  return (
    <>
      <Stack.Screen options={{ title: 'Authorization' }} />
      {doc.isPending || me.isPending ? (
        <Loading label="Loading the authorization" />
      ) : (
        <Screen width="column" topInset={false} top={<ViewingBanner />} title="Authorization" subtitle={`What lets Sepia act in ${whose} name.`} onRefresh={() => doc.refetch()}>
          {doc.error ? <ErrorState error={doc.error} onRetry={() => void doc.refetch()} /> : null}
          {d?.current ? (
            <>
              <Card style={{ gap: space.md }}>
                <View style={{ gap: 2 }}>
                  <Text variant="bodyStrong">
                    Signed {longDate(d.current.signedAt)} at {time(d.current.signedAt)}
                  </Text>
                  <Text variant="caption" tone="muted">
                    By {d.current.signedName}
                    {d.current.onBehalfOf ? `, on behalf of ${d.current.onBehalfOf}` : ''}. Sepia keeps this exact text with the signature, and it is in your data export.
                  </Text>
                </View>
                <View style={{ borderRadius: radius.md, backgroundColor: c.sunken, padding: space.md }}>
                  <Text variant="callout" selectable style={{ lineHeight: 22 }}>
                    {d.current.text ?? 'This authorization was signed before Sepia stored the text with each signature. Withdraw it and sign again to have the exact text on record.'}
                  </Text>
                </View>
              </Card>
              <Card style={{ gap: space.md }}>
                <Text variant="bodyStrong">Withdraw it</Text>
                <Text variant="callout" tone="muted">
                  Stops all new work in {whose} name until a new authorization is signed. The withdrawal is recorded. Nothing is deleted: for that, use Delete in Settings.
                </Text>
                <Button label="Withdraw the authorization" variant="danger" size="sm" icon="hand-left-outline" loading={revoke.isPending} onPress={() => void askRevoke()} style={{ alignSelf: 'flex-start' }} />
                {revoke.error ? (
                  <Text variant="caption" tone="danger" role="alert">
                    {revoke.error instanceof Error ? revoke.error.message : 'Could not withdraw it. Try again.'}
                  </Text>
                ) : null}
              </Card>
            </>
          ) : d ? (
            <>
              <Notice tone={d.revokedAt ? 'warn' : 'brand'} icon={d.revokedAt ? 'hand-left-outline' : 'information-circle-outline'}>
                {stopped
                  ? `${them ?? 'The person this profile is about'} asked Sepia to stop on ${longDate(me.data!.customer!.stoppedByPersonAt)}, so the authorization is withdrawn. Nothing is sent, submitted or searched in ${whose} name. Only ${them ?? 'they'} can allow it again, from the private link Sepia emailed them. After that you can sign here again.`
                  : d.revokedAt
                  ? `The authorization was withdrawn on ${longDate(d.revokedAt)}. Nothing is sent, submitted or searched in ${whose} name. Sign below to start again.`
                  : 'No authorization is signed yet. Nothing is sent in your name until one is.'}
              </Notice>
              {stopped ? null : signer ? (
                <Card style={{ gap: space.md }}>
                  <Text variant="bodyStrong">Sign {d.revokedAt ? 'a new authorization' : 'the authorization'}</Text>
                  <View style={{ borderRadius: radius.md, backgroundColor: c.sunken, padding: space.md }}>
                    <Text variant="callout" selectable style={{ lineHeight: 22 }}>
                      {d.text}
                    </Text>
                  </View>
                  <Field label={them ? 'Type your own full legal name to sign' : 'Type your full legal name to sign'} value={typed} onChangeText={setTyped} placeholder={signer} autoCapitalize="words" autoCorrect={false} error={typed.length > 3 && !matches ? `Type it exactly as: ${signer}` : sign.error instanceof Error ? sign.error.message : null} />
                  <Checkbox checked={agree} onChange={setAgree}>
                    <Text>{them ? `I may act for ${them}, as this authorization says. I have read it and I sign it electronically on ${them}'s behalf.` : 'I have read this authorization and I sign it electronically.'}</Text>
                  </Checkbox>
                  <Button label={d.revokedAt ? 'Sign and start again' : 'Sign authorization'} icon="create-outline" disabled={!matches || !agree} loading={sign.isPending} onPress={() => sign.mutate()} style={{ alignSelf: 'flex-start' }} />
                </Card>
              ) : (
                <Notice tone="warn">Add a legal name first: it is what the authorization is signed with.</Notice>
              )}
            </>
          ) : null}

          {d?.history.length ? (
            <View>
              <SectionTitle title="History" note="Every signature and withdrawal is kept." />
              <Card style={{ gap: space.sm }}>
                {[...d.history].reverse().map((h, i) => (
                  <View key={`${h.at}-${i}`} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.md }}>
                    <Text variant="callout">{WHAT[h.kind]}</Text>
                    <Text variant="caption" tone="faint">
                      {longDate(h.at)} · {time(h.at)}
                    </Text>
                  </View>
                ))}
              </Card>
            </View>
          ) : null}
        </Screen>
      )}
    </>
  )
}
