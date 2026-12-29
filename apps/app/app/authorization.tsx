import { Stack } from 'expo-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, ApiError, queryKeys, useAuthorization, useMe } from '../src/api'
import { useAuthGate } from '../src/auth/guard'
import { useConfirm } from '../src/components/Confirm'
import { Screen } from '../src/components/Screen'
import { DocumentText } from '../src/components/Sheet'
import { SignSheet, useSignature } from '../src/components/Signature'
import { Text } from '../src/components/Text'
import { Button, ErrorState, Loading, Notice, Row, Rows, Section } from '../src/components/ui'
import { TextSheet } from '../src/frame/sheets'
import { config } from '../src/lib/config'
import { haptics } from '../src/lib/haptics'
import { longDate, signedDate, time } from '../src/lib/format'
import { memberFirstName, useProfile } from '../src/profile/ProfileProvider'
import { People } from '../src/profile/People'
import { useLayout } from '../src/theme/ThemeProvider'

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
  const signer = doc.data?.signerName ?? ''
  const { wide } = useLayout()
  const signature = useSignature(signer)

  const revoke = useMutation({
    mutationFn: () => api.revokeAuthorization(),
    onSuccess: (next) => {
      haptics.success()
      qc.setQueryData(queryKeys.me, next)
      void qc.invalidateQueries()
    },
  })
  const sign = useMutation({
    mutationFn: (signedName: string) => api.authorize({ signedName, agree: true, textHash: doc.data!.textHash }),
    onSuccess: (next) => {
      haptics.success()
      qc.setQueryData(queryKeys.me, next)
      signature.reset()
      void qc.invalidateQueries()
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'authorization_changed') void doc.refetch()
    },
  })

  if (gate) return gate
  if (config.mode === 'self') {
    return (
      <Screen deep title="Authorization">
        <Notice>You run Sepia yourself and act for yourself, so there is nothing to sign and nothing to withdraw.</Notice>
      </Screen>
    )
  }
  const d = doc.data
  // A managed adult said stop, from their own link: the API takes no signature until they allow it again.
  const stopped = me.data?.customer?.stoppedByPersonAt != null
  const whose = them ? `${them}'s` : 'your'

  const askRevoke = async () => {
    const ok = await confirm({
      title: 'Take the permission back?',
      message: `Everything stops at once: no more letters, forms, opt-outs or searches in ${whose} name, and anything queued is canceled. Letters already sent stay sent, and companies may still answer them. Everything done so far stays here. You can sign again later.`,
      confirmLabel: 'Take it back',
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
        <Screen deep top={<People />} title={d?.current ? `This lets us act in ${whose} name.` : stopped || d?.revokedAt ? 'The permission is withdrawn.' : `This page lets us act in ${whose} name.`} ink={d?.current ? <TextSheet label="The authorization"><DocumentText text={d.current.text ?? 'This authorization was signed before we stored the text with each signature. Withdraw it and sign again to have the exact text on record.'} /></TextSheet> : undefined} inkLabel="The authorization, as signed" onRefresh={() => doc.refetch()}>
          {doc.error ? <ErrorState error={doc.error} onRetry={() => void doc.refetch()} /> : null}
          {d?.current ? (
            <>
              <Section
                title={`Signed ${longDate(d.current.signedAt)}`}
                note={`By ${d.current.signedName}${d.current.onBehalfOf ? `, on behalf of ${d.current.onBehalfOf}` : ''}, at ${time(d.current.signedAt)} your time. The page itself writes the day as ${signedDate(d.current.signedAt)}. We keep this exact text with the signature, and it is in your export.`}
              >
                <Text tone="muted">The text stands {wide ? 'beside this' : 'at the end of this page'}, word for word.</Text>
              </Section>
              <Section title="Take it back">
                <Text variant="small" tone="muted">
                  All new work in {whose} name stops at once, until it is signed again. We record that you took it back. Nothing is deleted: that is done under Information.
                </Text>
                <Button label="Take the permission back" variant="danger" size="sm" loading={revoke.isPending} onPress={() => void askRevoke()} style={{ alignSelf: 'flex-start' }} />
                {revoke.error ? (
                  <Text variant="small" tone="danger" role="alert">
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
                  <SignSheet text={d.text} signature={signature} label={them ? 'Type your own full legal name to sign' : 'Type your full legal name to sign'} hint={`As saved on ${them ? 'your profile' : 'this profile'}: ${signer}`} error={sign.error instanceof Error ? sign.error.message : null}>
                    {them ? `I may act for ${them}, as this authorization says. I have read it and I sign it electronically on ${them}'s behalf.` : 'I have read this authorization and I sign it electronically.'}
                  </SignSheet>
                  <Button label={d.revokedAt ? 'Sign and start again' : 'Sign authorization'} loading={sign.isPending} onPress={() => signature.attempt(sign.mutate)} style={{ alignSelf: 'flex-start' }} />
                </Section>
              ) : (
                <Notice tone="warn">Add a legal name first: it is what the authorization is signed with.</Notice>
              )}
            </>
          ) : null}

          {d?.history.length ? (
            <Section title="History" note="Every signature and withdrawal is kept. The times are yours.">
              <Rows>
                {[...d.history].reverse().map((h, i, all) => (
                  <Row key={`${h.at}-${i}`} label={WHAT[h.kind]} value={`${longDate(h.at)}, ${time(h.at)}`} />
                ))}
              </Rows>
            </Section>
          ) : null}
        </Screen>
      )}
    </>
  )
}
