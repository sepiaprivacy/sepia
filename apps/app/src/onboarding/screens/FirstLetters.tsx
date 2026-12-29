import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, queryKeys, useFirstLetters } from '../../api'
import { Text } from '../../components/Text'
import { Actions, Busy, Button, Link, Notice } from '../../components/ui'
import { Wrong } from '../../frame/Answered'
import { LetterSheet } from '../../frame/sheets'
import { brandName } from '../../lib/format'
import { haptics } from '../../lib/haptics'
import { listed } from '../../lib/say'
import { firstLettersSaid } from '../../lib/words'
import { LastStep } from '../Last'
import type { OnboardingController } from '../state'
import { useWho } from '../subject'

/**
 * What the person approves is what is sent. The first letter and the list of who is written to first both come from
 * the server (GET /api/onboarding/letter-preview), made by the code that sends them: the same queue, the same
 * details, the same template. The app builds neither.
 */
function usePreview() {
  return useQuery({ queryKey: queryKeys.letterPreview, queryFn: () => api.letterPreview(), staleTime: 0 })
}

/** How long it waits for the mailbox before it says that something is wrong and offers a way out. */
const PATIENCE_MS = 25_000

/** The mailbox the letters go out from is made once the authorization is signed. Until it is there, that is what the page says. */
function useMailbox() {
  const me = useQuery({ queryKey: queryKeys.me, queryFn: () => api.me(), refetchInterval: (q) => (q.state.data?.customer?.mailbox ? false : 1500) })
  const mailbox = me.data?.customer?.mailbox ?? null
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (mailbox) return
    const t = setTimeout(() => setSlow(true), PATIENCE_MS)
    return () => clearTimeout(t)
  }, [mailbox])
  return { mailbox, slow, step: me.data?.customer?.onboardingStep, refetch: me.refetch }
}

/**
 * The first letter, exactly as it goes out, and the yes to all of them. The companies named are the ones the server writes to first, in its
 * order, and the number is the number of letters that go on the first day. Nothing goes out before the button.
 */
export function LetterScreen({ ctl, onApproved }: { ctl: OnboardingController; onApproved: () => void }) {
  const box = useMailbox()
  return box.mailbox ? <Letters ctl={ctl} mailbox={box.mailbox} onApproved={onApproved} /> : <Making ctl={ctl} box={box} />
}

function Making({ ctl, box }: { ctl: OnboardingController; box: ReturnType<typeof useMailbox> }) {
  const who = useWho(ctl.data.legalName)
  // The server makes the mailbox once what comes before it is done. If it says that a step is still open, go there instead of waiting.
  const blocked = box.step === 'profile' ? 'jurisdiction' : box.step === 'authorize' ? 'authorize' : null
  const title = blocked ? 'One step is still open.' : box.slow ? 'This is taking longer than it should.' : `Making the mailbox ${who.your} letters come from.`
  const lead = blocked === 'authorize' ? `The page to sign is not signed yet, so ${who.your} mailbox cannot be made.` : blocked ? 'A step before this one is not finished yet.' : box.slow ? `${who.Your} mailbox is not ready yet. Nothing is lost. Try again, or go back a step.` : undefined
  return (
    <LastStep title={title} lead={lead}>
      {blocked ? (
        <Button label={blocked === 'authorize' ? 'Go to the page to sign' : 'Go back to your details'} onPress={() => ctl.go(blocked)} style={{ alignSelf: 'flex-start' }} />
      ) : box.slow ? (
        <Actions>
          <Button label="Try again" onPress={() => void box.refetch()} />
          <Link role="button" label="Go back" onPress={() => ctl.go(ctl.steps.includes('authorize') ? 'authorize' : 'details')} />
        </Actions>
      ) : (
        <Busy label="This takes a few seconds" />
      )}
    </LastStep>
  )
}

function Letters({ ctl, mailbox, onApproved }: { ctl: OnboardingController; mailbox: string; onApproved: () => void }) {
  const qc = useQueryClient()
  const who = useWho(ctl.data.legalName)
  const preview = usePreview()
  const q = useFirstLetters()
  const [open, setOpen] = useState(false)
  const l = preview.data?.letter ?? null
  const batch = q.data?.first ?? []
  const n = batch.length
  const held = q.data?.held === true
  const approve = useMutation({
    mutationFn: () => api.approveFirstLetters(),
    onSuccess: (me) => {
      qc.setQueryData(queryKeys.me, me)
      void qc.invalidateQueries({ queryKey: queryKeys.dashboard })
      haptics.success()
      onApproved()
    },
  })
  const failed = preview.error ?? q.error
  const title = !q.data ? `${who.Your} first letter.` : `This is ${who.your} first letter. ${held ? 'It goes out when letters start.' : n ? (n === 1 ? 'It goes out today.' : `${n} go out today.`) : ''}`.trim()
  return (
    <LastStep
      title={title}
      lead={q.data ? `${firstLettersSaid(q.data, who.dep ? who.first : null)} Nothing goes out before you say so here.` : failed ? undefined : 'One moment.'}
      ink={
        l ? (
          <>
            <Text style={{ marginBottom: 14 }}>{`To ${brandName(l.broker)}, exactly as it goes out.`}</Text>
            <LetterSheet from={l.from} to={l.to} at={null} subject={l.subject} text={l.body} whole />
          </>
        ) : undefined
      }
      inkLabel="The first letter"
    >
      {failed ? (
        <Notice tone="danger" action={<Button size="sm" variant="secondary" label="Try again" onPress={() => void Promise.all([preview.refetch(), q.refetch()])} style={{ alignSelf: 'flex-start' }} />}>
          The letters could not be loaded. Check your connection and try again.
        </Notice>
      ) : null}
      {/* What is missing in it is said before the yes: a company may not find somebody by the name alone. */}
      {q.data && !q.data.emails.length ? <Text>{q.data.unconfirmed.length ? `No email address is confirmed yet, so these letters carry the name and place only. ${listed(q.data.unconfirmed)} will be listed once the link we sent is opened.` : 'You chose no email address, so these letters carry the name and place only. Some companies will not find a record that way.'}</Text> : null}
      <View style={{ gap: 12 }}>
        <Actions>
          <Button label={held || !n ? 'Approve the letters' : n === 1 ? 'Send it' : 'Send them'} disabled={!q.data || !preview.data} loading={approve.isPending} onPress={() => approve.mutate()} />
          {n ? <Link role="button" label="Read who gets one" expanded={open} onPress={() => setOpen(!open)} /> : null}
        </Actions>
        <Wrong error={approve.error} otherwise="Could not approve. Try again." />
        {open && q.data ? (
          <View style={{ gap: 12 }}>
            <Text>{`${listed(batch.map((b) => brandName(b.name)))}.`}</Text>
            <Text variant="small" tone="muted">
              {`They come from ${mailbox}, and companies are asked to reply to it, so they have no reason to write to ${who.dep ? `${who.first}’s` : 'your'} own inbox.${q.data.emails.length ? ` Each lists ${listed(q.data.emails)}, and no ID, no birth date and no phone number.` : ''} The wording is fixed for the law where ${who.dep ? `${who.first} lives` : 'you live'}. The AI never writes legal text. You can pause everything in Settings.`}
            </Text>
          </View>
        ) : null}
      </View>
    </LastStep>
  )
}
