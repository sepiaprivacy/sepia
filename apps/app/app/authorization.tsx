import { useState } from 'react'
import { Stack } from 'expo-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, ApiError, queryKeys, useAuthorization, useMe } from '../src/api'
import { useAuthGate } from '../src/auth/guard'
import { useConfirm } from '../src/components/Confirm'
import { Screen } from '../src/components/Screen'
import { DocumentText, Sheet } from '../src/components/Sheet'
import { Text } from '../src/components/Text'
import { Button, Checkbox, ErrorState, Field, Loading, Notice, Row, Rows, Section } from '../src/components/ui'
import { config } from '../src/lib/config'
import { haptics } from '../src/lib/haptics'
import { longDate, time } from '../src/lib/format'
import { memberFirstName, useProfile } from '../src/profile/ProfileProvider'
import { ViewingBanner } from '../src/profile/ProfileSwitcher'

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
const WHAT: Record<'signed' | 'superseded' | 'revoked', string> = { signed: 'Signed', superseded: 'Replaced by a new signature', revoked: 'Withdrawn' }

/**
 * The authorization for the active profile: the exact text that was signed, when and by whom; withdrawing it (which
 * stops all new work, and is recorded); and signing again afterwards.
 */
export default function AuthorizationScreen() {
  const gate = useAuthGate()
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
      <Screen width="column" topInset={false} title="Authorization">
        <Notice>You run Sepia yourself and act for yourself, so there is nothing to sign and nothing to withdraw.</Notice>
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
      message: `Sepia stops at once: no more letters, forms, opt-outs or searches in ${whose} name, and anything queued is canceled. Letters already sent stay sent, and brokers may still answer them. Everything stays on ${them ? 'the' : 'your'} dashboard. You can sign a new authorization later.`,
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
              <Section
                title={`Signed ${longDate(d.current.signedAt)}`}
                note={`By ${d.current.signedName}${d.current.onBehalfOf ? `, on behalf of ${d.current.onBehalfOf}` : ''}, at ${time(d.current.signedAt)}. Sepia keeps this exact text with the signature, and it is in your data export.`}
              >
                <Sheet padded>
                  <Text variant="callout" selectable>
                    {d.current.text ?? 'This authorization was signed before Sepia stored the text with each signature. Withdraw it and sign again to have the exact text on record.'}
                  </Text>
                </Sheet>
              </Section>
              <Section title="Withdraw it">
                <Text variant="callout" tone="muted">
                  Stops all new work in {whose} name until a new authorization is signed. The withdrawal is recorded. Nothing is deleted: for that, use Delete in Settings.
                </Text>
                <Button label="Withdraw the authorization" variant="danger" size="sm" loading={revoke.isPending} onPress={() => void askRevoke()} style={{ alignSelf: 'flex-start' }} />
                {revoke.error ? (
                  <Text variant="caption" tone="danger" role="alert">
                    {revoke.error instanceof Error ? revoke.error.message : 'Could not withdraw it. Try again.'}
                  </Text>
                ) : null}
              </Section>
            </>
          ) : d ? (
            <>
              <Notice tone={d.revokedAt ? 'warn' : 'brand'}>
                {stopped
                  ? `${them ?? 'The person this profile is about'} asked Sepia to stop on ${longDate(me.data!.customer!.stoppedByPersonAt)}, so the authorization is withdrawn. Nothing is sent, submitted or searched in ${whose} name. Only ${them ?? 'they'} can allow it again, from the private link Sepia emailed them. After that you can sign here again.`
                  : d.revokedAt
                  ? `The authorization was withdrawn on ${longDate(d.revokedAt)}. Nothing is sent, submitted or searched in ${whose} name. Sign below to start again.`
                  : 'No authorization is signed yet. Nothing is sent in your name until one is.'}
              </Notice>
              {stopped ? null : signer ? (
                <Section title={`Sign ${d.revokedAt ? 'a new authorization' : 'the authorization'}`}>
                  <Sheet padded>
                    <Text variant="callout" selectable>
                      {d.text}
                    </Text>
                  </Sheet>
                  <Field label={them ? 'Type your own full legal name to sign' : 'Type your full legal name to sign'} value={typed} onChangeText={setTyped} placeholder={signer} autoCapitalize="words" autoCorrect={false} error={typed.length > 3 && !matches ? `Type it exactly as: ${signer}` : sign.error instanceof Error ? sign.error.message : null} />
                  <Checkbox checked={agree} onChange={setAgree}>
                    <Text variant="callout">{them ? `I may act for ${them}, as this authorization says. I have read it and I sign it electronically on ${them}'s behalf.` : 'I have read this authorization and I sign it electronically.'}</Text>
                  </Checkbox>
                  <Button label={d.revokedAt ? 'Sign and start again' : 'Sign authorization'} disabled={!matches || !agree} loading={sign.isPending} onPress={() => sign.mutate()} style={{ alignSelf: 'flex-start' }} />
                </Section>
              ) : (
                <Notice tone="warn">Add a legal name first: it is what the authorization is signed with.</Notice>
              )}
            </>
          ) : null}

          {d?.history.length ? (
            <Section title="History" note="Every signature and withdrawal is kept.">
              <Rows>
                {[...d.history].reverse().map((h, i, all) => (
                  <Row key={`${h.at}-${i}`} label={WHAT[h.kind]} value={`${longDate(h.at)} · ${time(h.at)}`} last={i === all.length - 1} />
                ))}
              </Rows>
            </Section>
          ) : null}
        </Screen>
      )}
    </>
  )
}
