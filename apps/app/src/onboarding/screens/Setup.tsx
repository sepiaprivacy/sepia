import { useEffect, useState } from 'react'
import { ActivityIndicator, ScrollView, View } from 'react-native'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError, queryKeys, useAuthorization } from '../../api'
import { Disclosure } from '../../components/Disclosure'
import { Button, Checkbox, Field, Notice } from '../../components/ui'
import { EmailList } from '../../profile/EmailList'
import { Text } from '../../components/Text'
import { Sepia } from '../../guide/Sepia'
import { config } from '../../lib/config'
import { noLettersEmailWarning } from '../../lib/format'
import { haptics } from '../../lib/haptics'
import { useTheme } from '../../theme/ThemeProvider'
import { radius, space } from '../../theme/tokens'
import { DetailsForm } from '../../profile/DetailsForm'
import { Cta, Headline, Lead, SecondaryCta, SepiaSays, Reveal, Step } from '../components'
import type { OnboardingController } from '../state'
import { useWho } from '../subject'

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

/**
 * Which addresses go into letters. Brokers file people by email, so listing an address helps them find the record,
 * and it also tells them that address. So every address is a choice, the sign-in email included, and none is
 * required: a child often has none. Anything but the sign-in email is confirmed by a link first.
 */
export function EmailsScreen({ ctl }: { ctl: OnboardingController }) {
  const who = useWho(ctl.data.legalName)
  const me = useQuery({
    queryKey: queryKeys.me,
    queryFn: () => api.me(),
    refetchInterval: (q) => (q.state.data?.customer?.knownEmails.some((e) => !e.verifiedAt) ? 3000 : false),
  })
  const emails = me.data?.customer?.knownEmails ?? []
  // No address in letters is allowed, but say what that means for being found.
  const noEmail = noLettersEmailWarning(me.data?.customer, who.dep ? who.first : undefined)
  return (
    <Step footer={<Cta label={emails.length ? 'Continue' : `Continue without an email`} variant={emails.length ? 'primary' : 'secondary'} onPress={ctl.next} />}>
      <View style={{ gap: space.md }}>
        <Headline text={who.dep ? `Which emails should ${who.first}'s letters list?` : 'Which emails should your letters list?'} highlight="emails" />
        <Lead>
          {who.dep
            ? `Brokers file people by email. Listing an address ${who.first} has used helps a broker find the record, and it tells that broker the address. Add only the ones you want in the letters. If ${who.first} has none, carry on.`
            : 'Brokers file people by email. Listing an address helps a broker find your record, and it tells that broker the address. Add only the ones you want in your letters.'}
        </Lead>
      </View>
      <EmailList signInOffer={!who.dep} />
      {noEmail ? (
        <Notice tone="warn" icon="alert-circle-outline">
          {noEmail}
        </Notice>
      ) : null}
      <Text variant="caption" tone="faint">
        Letters list an address only once it is confirmed. You can add or remove addresses later in Settings.
      </Text>
    </Step>
  )
}

/** Asked of everyone, all optional: the facts that tell this person apart from others with the same name. */
export function DetailsScreen({ ctl, onDone }: { ctl: OnboardingController; onDone: () => void }) {
  const who = useWho(ctl.data.legalName)
  return (
    <Step>
      <View style={{ gap: space.md }}>
        <Headline text={who.dep ? `Help us find the right ${who.first}.` : 'Help us find the right you.'} highlight={who.dep ? who.first : 'right you'} />
        <Lead>{ctl.auditOnly ? 'Other people may share your name. Anything you add here helps tell your listings from theirs. It is all optional, and you can change it later.' : `Other people may share ${who.dep ? `${who.first}'s` : 'your'} name. Anything you add here helps us remove the right listings and ask you fewer questions. It's all optional, and you can change it later.`}</Lead>
      </View>
      <DetailsForm setup onDone={onDone} />
    </Step>
  )
}

/**
 * Cloud only: the one-page authorization, signed by typing a full legal name. The text comes from the API, which
 * stores the exact words with the signature. For a dependent the guardian signs on their behalf, with the guardian's
 * own saved legal name (the API rejects anything else).
 */
export function AuthorizeScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const qc = useQueryClient()
  const who = useWho(ctl.data.legalName)
  const doc = useAuthorization()
  const signer = doc.data?.signerName ?? ''
  const [typed, setTyped] = useState('')
  const [agree, setAgree] = useState(false)
  const matches = !!signer && norm(typed) === norm(signer)
  const sign = useMutation({
    mutationFn: () => api.authorize({ signedName: typed.trim(), agree: true, textHash: doc.data!.textHash }),
    onSuccess: (next) => {
      qc.setQueryData(queryKeys.me, next)
      void qc.invalidateQueries({ queryKey: queryKeys.authorization })
      haptics.success()
      ctl.next()
    },
    // The text carries today's date and the saved name: if either changed since it was shown, show it again.
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'authorization_changed') void doc.refetch()
    },
  })
  const signError = sign.error instanceof Error ? sign.error.message : null
  return (
    <Step footer={<Cta label={who.dep ? `Sign for ${who.first}` : 'Sign authorization'} icon="create-outline" disabled={!matches || !agree || !doc.data} loading={sign.isPending} onPress={() => sign.mutate()} />}>
      <View style={{ gap: space.md }}>
        {who.dep ? <Headline text={`Sign for ${who.first}.`} highlight={`for ${who.first}`} /> : <Headline text="Let your agent act for you." highlight="act for you" />}
        <Lead>
          {who.dep
            ? `This page lets Sepia write to brokers in ${who.first}'s name. You sign it with your own legal name, and you can withdraw it at any time in Settings.`
            : 'This one page is what lets Sepia write to brokers in your name. Sepia keeps the exact text you sign, and you can withdraw it at any time in Settings.'}
        </Lead>
      </View>
      {who.dep && doc.data && !signer ? (
        <Notice tone="warn" icon="alert-circle-outline">
          Finish setting up your own profile first: your saved legal name is what you sign with for {who.first}.
        </Notice>
      ) : null}
      {doc.error ? (
        <Notice tone="danger" icon="alert-circle-outline" action={<Button label="Try again" size="sm" variant="secondary" onPress={() => void doc.refetch()} />}>
          The authorization could not be loaded.
        </Notice>
      ) : null}
      <View style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, maxHeight: 320 }}>
        <ScrollView contentContainerStyle={{ padding: space.lg }} nestedScrollEnabled accessibilityLabel="Authorization text">
          {doc.data ? (
            <Text variant="callout" selectable>
              {doc.data.text}
            </Text>
          ) : (
            <ActivityIndicator color={c.brand} />
          )}
        </ScrollView>
      </View>
      <Field
        label={who.dep ? 'Type your own full legal name to sign' : 'Type your full legal name to sign'}
        value={typed}
        onChangeText={setTyped}
        placeholder={signer}
        autoCapitalize="words"
        autoCorrect={false}
        autoComplete="name"
        error={typed.length > 3 && !matches && signer ? `Type it exactly as: ${signer}` : signError}
        help={who.dep ? `As saved on your profile: ${signer}` : `This is the name on your letters: ${signer}. If it is misspelled, go back and fix it before you sign.`}
        style={matches ? { fontStyle: 'italic', fontSize: 20 } : undefined}
      />
      <Checkbox checked={agree} onChange={setAgree}>
        <Text>
          {who.dep
            ? `I may act for ${who.first}, as this authorization says. I have read it and I sign it electronically on ${who.first}'s behalf.`
            : 'I have read this authorization and I sign it electronically.'}
        </Text>
      </Checkbox>
    </Step>
  )
}

/** How long the mailbox screen waits before it says something is wrong and offers a way out. */
const MAILBOX_PATIENCE_MS = 25_000

/** "Your private privacy address is …" */
export function MailboxScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const who = useWho(ctl.data.legalName)
  const me = useQuery({ queryKey: queryKeys.me, queryFn: () => api.me(), refetchInterval: (q) => (q.state.data?.customer?.mailbox ? false : 1500) })
  const mailbox = me.data?.customer?.mailbox
  const step = me.data?.customer?.onboardingStep
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (mailbox) return haptics.success()
    const t = setTimeout(() => setSlow(true), MAILBOX_PATIENCE_MS)
    return () => clearTimeout(t)
  }, [mailbox])
  if (!mailbox) {
    // The server creates the mailbox once what comes before it is done. If it says a step is still open, go there
    // instead of spinning; if it just takes long, say so and leave a way out.
    const blocked = step === 'profile' ? 'jurisdiction' : step === 'authorize' ? 'authorize' : null
    return (
      <Step
        center
        footer={
          blocked ? (
            <Cta label={blocked === 'authorize' ? 'Go to the authorization' : 'Go back to your details'} onPress={() => ctl.go(blocked, -1)} />
          ) : slow ? (
            <>
              <Cta label="Try again" icon="refresh" onPress={() => void me.refetch()} />
              <SecondaryCta label="Go back" onPress={() => ctl.go(ctl.steps.includes('authorize') ? 'authorize' : 'details', -1)} />
            </>
          ) : undefined
        }
      >
        <View style={{ alignItems: 'center', gap: space.lg }} role="progressbar" accessibilityLabel="Creating the private mailbox">
          <Sepia pose="thinking" size={130} />
          {blocked || slow ? null : <ActivityIndicator color={c.brand} />}
          <Text tone="muted" center>
            {blocked
              ? blocked === 'authorize'
                ? `The authorization is not signed yet, so ${who.your} mailbox cannot be created.`
                : 'A step before this one is not finished yet.'
              : slow
                ? `Creating ${who.your} mailbox is taking longer than it should. Nothing is lost. Try again, or go back a step.`
                : `Creating ${who.your} private mailbox…`}
          </Text>
        </View>
      </Step>
    )
  }
  const selfMode = config.mode === 'self'
  return (
    <Step center footer={<Cta label="Show me the first letter" onPress={ctl.next} />}>
      <View style={{ alignItems: 'center', gap: space.md }}>
        <Sepia pose="envelope" size={150} />
        <SepiaSays>Brokers are asked to reply here, not to your inbox.</SepiaSays>
      </View>
      <View style={{ gap: space.md }}>
        <Text variant="headline" tone="muted" center>
          {selfMode ? 'Your letters go out from' : `${who.Your} private Sepia address is`}
        </Text>
        <Reveal delay={200}>
          <View style={{ borderRadius: radius.lg, padding: space.lg, backgroundColor: c.brandSoft, borderWidth: 1, borderColor: c.lineStrong }} accessibilityLabel={`The privacy address is ${mailbox}`}>
            <Text variant="headline" center selectable style={{ fontSize: 20 }}>
              {mailbox}
            </Text>
          </View>
        </Reveal>
        <Reveal delay={500}>
          <Lead>
            {selfMode
              ? 'Letters ask brokers to reply to this mailbox, and your agent reads the replies there.'
              : `Letters go out from it and ask brokers to reply to it, so brokers have no reason to write to ${who.dep ? `${who.first}'s` : 'your'} own inbox. The letters themselves list only the email addresses you chose, so brokers can find the records.`}
          </Lead>
        </Reveal>
      </View>
    </Step>
  )
}
