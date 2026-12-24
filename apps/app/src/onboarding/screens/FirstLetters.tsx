import { ActivityIndicator, View } from 'react-native'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, queryKeys, useFirstLetters } from '../../api'
import { Text } from '../../components/Text'
import { Sheet, SheetBody, SheetHead } from '../../components/Sheet'
import { Button, Notice } from '../../components/ui'
import { brandName, firstName } from '../../lib/format'
import { haptics } from '../../lib/haptics'
import { useTheme } from '../../theme/ThemeProvider'
import { space } from '../../theme/tokens'
import { Cta, Fact, Facts, Headline, Lead, Reveal, Step } from '../components'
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

/** The first letter, exactly as it will go out. */
export function LetterScreen({ ctl }: { ctl: OnboardingController }) {
  const who = useWho(ctl.data.legalName)
  const preview = usePreview()
  const l = preview.data?.letter ?? null
  return (
    <Step footer={<Cta label="Looks good" disabled={!preview.data} onPress={ctl.next} />}>
      <View style={{ gap: space.md }}>
        {/* The short name people know the company by; the letter itself uses the legal name. */}
        <Headline text={l ? `Here's ${who.your} first letter, to ${brandName(l.broker)}.` : `${who.Your} first letter.`} />
        <Lead>
          This is the letter as it will be sent, from {who.your} privacy address. The wording comes from fixed templates for the law where {who.dep ? `${who.first} lives` : 'you live'}. The AI never writes legal text.
        </Lead>
      </View>
      {l ? (
        <Reveal delay={150}>
          <Sheet label="Letter preview">
            <SheetHead
              rows={[
                ['From', l.from],
                ['To', l.to],
                ['Subject', l.subject],
              ]}
            />
            <SheetBody>{l.body}</SheetBody>
          </Sheet>
        </Reveal>
      ) : preview.error ? (
        <Notice tone="danger" action={<Button size="sm" variant="secondary" label="Try again" onPress={() => void preview.refetch()} />}>
          {preview.error instanceof Error ? preview.error.message : 'Could not load the letter.'}
        </Notice>
      ) : (
        <Text tone="muted">{preview.data ? 'There is no broker left to write to by email.' : 'Writing the letter…'}</Text>
      )}
      <Text variant="callout" tone="muted">
        This letter lists only the details shown above: no ID, no birth date, no phone number, and only the email addresses you put in letters.
      </Text>
    </Step>
  )
}

/**
 * Approval. The companies named are the ones the server sends to first, in its sending order, and the number on the
 * button is the number that goes on day one.
 */
export function ApproveScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const qc = useQueryClient()
  const first = firstName(ctl.data.legalName)
  const who = useWho(ctl.data.legalName)
  const q = useFirstLetters()
  const batch = q.data?.first ?? []
  const n = batch.length
  const approve = useMutation({
    mutationFn: () => api.approveFirstLetters(),
    onSuccess: (me) => {
      qc.setQueryData(queryKeys.me, me)
      void qc.invalidateQueries({ queryKey: queryKeys.dashboard })
      haptics.success()
      ctl.next()
    },
  })
  return (
    <Step
      footer={
        <>
          <Cta label={q.data?.held ? 'Approve the letters' : n ? `Approve and send ${n} letter${n === 1 ? '' : 's'}` : 'Approve and start'} disabled={!q.data} loading={approve.isPending} onPress={() => approve.mutate()} />
          {approve.error ? (
            <Text tone="danger" variant="callout" role="alert">
              {approve.error instanceof Error ? approve.error.message : 'Could not approve. Try again.'}
            </Text>
          ) : null}
        </>
      }
    >
      <Headline text={who.dep ? `Ready to send ${who.first}'s first letters?` : `${first ? `${first}, ready` : 'Ready'} to send the first letters?`} />
      {q.data ? (
        <>
          <Facts>
            <Fact k={q.data.held ? 'First' : 'Today'}>{`These ${n} go first: people-search sites, then the brokers with the most deletion requests on record.`}</Fact>
            <Fact k="After that">{`Up to ${q.data.perDay} a day, until all ${q.data.byEmail} companies that take requests by email have heard from ${who.dep ? who.first : 'you'}.`}</Fact>
            {q.data.byForm ? <Fact k="Web forms">{`Another ${q.data.byForm} only take a web form: your agent tries those a few a day.`}</Fact> : null}
            {q.data.optOuts ? <Fact k="Opt-outs">{`This also starts the opt-out for the ${q.data.optOuts === 1 ? 'listing' : `${q.data.optOuts} listings`} you said ${q.data.optOuts === 1 ? 'is' : 'are'} you.`}</Fact> : null}
            {q.data.emails.length ? (
              <Fact k={q.data.emails.length === 1 ? 'Email listed' : 'Emails listed'}>
                {q.data.emails.map((e) => (
                  <Text key={e} variant="mono" selectable style={{ lineHeight: 22 }}>
                    {e}
                  </Text>
                ))}
              </Fact>
            ) : null}
          </Facts>
          {q.data.emails.length ? null : (
            <Notice tone="warn">
              {q.data.unconfirmed.length
                ? `No email address is confirmed yet, so these letters carry the name and place only. ${q.data.unconfirmed.join(', ')} will be listed once its confirmation link is opened.`
                : 'You chose no email address, so these letters carry the name and place only. Some brokers will not find a record that way.'}
            </Notice>
          )}
          {n ? (
            <View style={{ gap: space.sm }}>
              <Text variant="headline">First letters go to</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: space.lg }}>
                {batch.map((b) => (
                  <View key={b.brokerId} style={{ flexGrow: 1, flexBasis: '45%', justifyContent: 'center', minHeight: 38, paddingVertical: space.sm, borderTopWidth: 1, borderTopColor: c.line }}>
                    <Text variant="callout">{brandName(b.name)}</Text>
                  </View>
                ))}
              </View>
            </View>
          ) : null}
        </>
      ) : q.error ? (
        <Notice tone="danger" action={<Button size="sm" variant="secondary" label="Try again" onPress={() => void q.refetch()} />}>
          The list could not be loaded. Check your connection and try again.
        </Notice>
      ) : (
        <ActivityIndicator color={c.brand} style={{ alignSelf: 'flex-start' }} />
      )}
      <Text variant="callout" tone="muted">
        You can pause your agent at any time in Settings.
      </Text>
    </Step>
  )
}
