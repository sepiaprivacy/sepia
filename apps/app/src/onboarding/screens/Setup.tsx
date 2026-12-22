import { useEffect, useState } from 'react'
import { ActivityIndicator, ScrollView, View } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AddEmailInput } from '@sepia/contracts'
import { api, ApiError, queryKeys, type Me } from '../../api'
import { useSession } from '../../auth/session'
import { Disclosure } from '../../components/Disclosure'
import { Button, Checkbox, Field, Notice } from '../../components/ui'
import { Text } from '../../components/Text'
import { Sepia } from '../../guide/Sepia'
import { config } from '../../lib/config'
import { haptics } from '../../lib/haptics'
import { useTheme } from '../../theme/ThemeProvider'
import { radius, space } from '../../theme/tokens'
import { DetailsForm } from '../../profile/DetailsForm'
import { authorizationText } from '../authorizationText'
import { Cta, Headline, Lead, SepiaSays, Reveal, Step } from '../components'
import type { OnboardingController } from '../state'
import { useSubject, useWho } from '../subject'

const validEmail = (s: string) => AddEmailInput.safeParse({ address: s.trim() }).success
const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

/**
 * Every address brokers might hold. Your sign-in email is already confirmed (you proved it by registering); every
 * other one gets a confirmation link, and letters list only confirmed ones, which the broker then sees: the screen
 * says so. A dependent may have none.
 */
export function EmailsScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const qc = useQueryClient()
  const session = useSession()
  const who = useWho(ctl.data.legalName)
  const me = useQuery({
    queryKey: queryKeys.me,
    queryFn: () => api.me(),
    refetchInterval: (q) => (q.state.data?.customer?.knownEmails.some((e) => !e.verifiedAt) ? 3000 : false),
  })
  const emails = me.data?.customer?.knownEmails ?? []
  const signInEmail = (me.data?.user?.email ?? session.email ?? '').toLowerCase()
  const [draft, setDraft] = useState('')
  const add = useMutation({
    mutationFn: (address: string) => api.addEmail(address),
    onSuccess: (next: Me) => {
      qc.setQueryData(queryKeys.me, next)
      setDraft('')
      haptics.success()
    },
  })
  const duplicate = emails.some((e) => e.address === draft.trim().toLowerCase())
  const canAdd = validEmail(draft) && !duplicate && !add.isPending
  const canContinue = emails.length > 0 || who.dep
  return (
    <Step footer={<Cta label={emails.length ? 'Continue' : who.dep ? `${who.first} has no email. Continue` : 'Add at least one email'} disabled={!canContinue} onPress={ctl.next} />}>
      <View style={{ gap: space.md }}>
        <Headline text={who.dep ? `Which emails might brokers know ${who.first} by?` : 'Which emails might brokers know you by?'} highlight="emails" />
        <Lead>
          {who.dep
            ? `Add any address ${who.first} has used for school, games or sign-ups. Each one gets a confirmation link, and every letter shows the confirmed ones to the broker. If ${who.first} has none, skip this.`
            : 'Add the addresses brokers might know you by. Each one is confirmed before it can go in a letter. Every letter shows the confirmed addresses to the broker, so add only the ones you want brokers to search for. The address you sign in with is already on the list and goes in every letter.'}
        </Lead>
      </View>
      <View style={{ gap: space.sm }}>
        {emails.map((e) => {
          const isSignIn = !who.dep && e.address === signInEmail
          return (
            <Reveal key={e.address} delay={0}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, paddingHorizontal: space.lg, borderRadius: radius.md, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line }}>
                <Ionicons name={e.verifiedAt ? 'checkmark-circle' : 'time-outline'} size={22} color={e.verifiedAt ? c.group.removed : c.warn} />
                <View style={{ flex: 1 }}>
                  <Text variant="bodyStrong" numberOfLines={1}>
                    {e.address}
                  </Text>
                  <Text variant="caption" tone="muted">
                    {isSignIn ? 'Your sign-in email · confirmed when you registered' : e.verifiedAt ? 'Confirmed' : 'Confirmation link sent. Check that inbox'}
                  </Text>
                </View>
              </View>
            </Reveal>
          )
        })}
      </View>
      <View style={{ gap: space.sm }}>
        <Field
          label={emails.length ? 'Add another email' : 'Email address'}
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
        <Button label="Add email" icon="add" variant="secondary" disabled={!canAdd} loading={add.isPending} onPress={() => add.mutate(draft.trim())} style={{ alignSelf: 'flex-start' }} />
      </View>
      <Text variant="caption" tone="faint">
        You can carry on while confirmations arrive. Letters only list confirmed addresses.
      </Text>
    </Step>
  )
}

/** Asked of everyone, all optional: the facts that tell this person apart from others with the same name. */
export function DetailsScreen({ ctl }: { ctl: OnboardingController }) {
  const who = useWho(ctl.data.legalName)
  return (
    <Step>
      <View style={{ gap: space.md }}>
        <Headline text={who.dep ? `Help us find the right ${who.first}.` : 'Help us find the right you.'} highlight={who.dep ? who.first : 'right you'} />
        <Lead>{`Other people may share ${who.dep ? `${who.first}'s` : 'your'} name. Anything you add here helps us remove the right listings and ask you fewer questions. It's all optional, and you can change it later.`}</Lead>
      </View>
      <DetailsForm setup onDone={ctl.next} />
    </Step>
  )
}

/**
 * Cloud only: the one-page authorization, signed by typing a full legal name. For a dependent the guardian signs on
 * their behalf, with the guardian's own saved legal name (the API rejects anything else).
 */
export function AuthorizeScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const qc = useQueryClient()
  const subject = useSubject()
  const who = useWho(ctl.data.legalName)
  const me = useQuery({ queryKey: queryKeys.me, queryFn: () => api.me() })
  const legalName = me.data?.customer?.legalName ?? ctl.data.legalName
  const signer = who.dep ? (subject.guardianName ?? '') : legalName
  const [typed, setTyped] = useState('')
  const [agree, setAgree] = useState(false)
  const matches = !!signer && norm(typed) === norm(signer)
  const sign = useMutation({
    mutationFn: () => api.authorize({ signedName: typed.trim(), agree: true }),
    onSuccess: (next) => {
      qc.setQueryData(queryKeys.me, next)
      haptics.success()
      ctl.next()
    },
  })
  const signError = sign.error instanceof ApiError && sign.error.status === 409 && who.dep ? `Sign with your own legal name exactly as saved on your profile: ${signer}.` : sign.error instanceof Error ? sign.error.message : null
  return (
    <Step footer={<Cta label={who.dep ? `Sign for ${who.first}` : 'Sign authorization'} icon="create-outline" disabled={!matches || !agree} loading={sign.isPending} onPress={() => sign.mutate()} />}>
      <View style={{ gap: space.md }}>
        {who.dep ? <Headline text={`Sign for ${who.first}.`} highlight={`for ${who.first}`} /> : <Headline text="Let your agent act for you." highlight="act for you" />}
        <Lead>
          {who.dep
            ? `This page is your permission, on ${who.first}'s behalf, for Sepia to write to brokers in ${who.first}'s name and handle their replies. You sign it with your own legal name.`
            : 'This one page is your permission for Sepia to write to brokers in your name and handle their replies.'}
        </Lead>
      </View>
      {who.dep && !signer ? (
        <Notice tone="warn" icon="alert-circle-outline">
          Finish setting up your own profile first: your saved legal name is what you sign with for {who.first}.
        </Notice>
      ) : null}
      <View style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, maxHeight: 320 }}>
        <ScrollView contentContainerStyle={{ padding: space.lg }} nestedScrollEnabled accessibilityLabel="Authorization text">
          <Text variant="callout" selectable>
            {authorizationText(legalName, me.data?.customer?.jurisdiction ?? ctl.data.jurisdiction, Date.now(), who.dep ? { name: signer, relationship: subject.relationship } : null)}
          </Text>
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
        error={typed.length > 3 && !matches ? `Type it exactly as: ${signer}` : signError}
        help={who.dep ? `As saved on your profile: ${signer}` : undefined}
        style={matches ? { fontStyle: 'italic', fontSize: 20 } : undefined}
      />
      <Checkbox checked={agree} onChange={setAgree}>
        <Text>
          {who.dep
            ? `I am ${who.first}'s parent or legal guardian, or I am legally authorized to act for ${who.first}. I have read this authorization and sign it electronically on ${who.first}'s behalf. I can revoke it at any time.`
            : 'I have read this authorization and I sign it electronically. I can revoke it at any time.'}
        </Text>
      </Checkbox>
    </Step>
  )
}

/** "Your private privacy address is …" */
export function MailboxScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const who = useWho(ctl.data.legalName)
  const me = useQuery({ queryKey: queryKeys.me, queryFn: () => api.me(), refetchInterval: (q) => (q.state.data?.customer?.mailbox ? false : 1500) })
  const mailbox = me.data?.customer?.mailbox
  useEffect(() => {
    if (mailbox) haptics.success()
  }, [mailbox])
  if (!mailbox) {
    return (
      <Step center>
        <View style={{ alignItems: 'center', gap: space.lg }} role="progressbar" accessibilityLabel="Creating the private mailbox">
          <Sepia pose="thinking" size={130} />
          <ActivityIndicator color={c.brand} />
          <Text tone="muted" center>
            Creating {who.your} private mailbox…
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
          {selfMode ? 'Your letters go out from' : `${who.Your} private privacy address is`}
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
              : `Letters go out from it and ask brokers to reply to it, and the agent reads the replies. ${who.dep ? `${who.first}'s` : 'Your'} letters also list the email addresses confirmed for letters, so brokers can find the right records.`}
          </Lead>
        </Reveal>
      </View>
    </Step>
  )
}
