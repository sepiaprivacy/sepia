import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AddEmailInput } from '@brokerhub/contracts'
import { api, queryKeys, type Me } from '../../api'
import { useSession } from '../../auth/session'
import { Button, Field } from '../../components/ui'
import { Text } from '../../components/Text'
import { Quill } from '../../guide/Quill'
import { config } from '../../lib/config'
import { firstName } from '../../lib/format'
import { haptics } from '../../lib/haptics'
import { useTheme } from '../../theme/ThemeProvider'
import { radius, space } from '../../theme/tokens'
import { authorizationText } from '../authorizationText'
import { Cta, Headline, Lead, QuillSays, Reveal, SecondaryCta, Step } from '../components'
import type { OnboardingController } from '../state'

const validEmail = (s: string) => AddEmailInput.safeParse({ address: s.trim() }).success

/** Cloud only: save progress with a magic link before anything is stored on the server. */
export function AccountScreen({ ctl, onSignedIn, saving }: { ctl: OnboardingController; onSignedIn: () => void; saving: boolean }) {
  const session = useSession()
  const { c } = useTheme()
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const first = firstName(ctl.data.legalName)
  const advanced = useRef(false)

  useEffect(() => {
    // Back from the magic link (deep link, or another tab on web): carry on by ourselves.
    if (sent && session.status === 'signedIn' && !advanced.current) {
      advanced.current = true
      haptics.success()
      onSignedIn()
    }
  }, [sent, session.status, onSignedIn])

  const send = async () => {
    setBusy(true)
    setError(null)
    try {
      await session.sendMagicLink(email)
      setSent(email.trim())
      haptics.success()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send the link.')
    } finally {
      setBusy(false)
    }
  }

  if (session.status === 'signedIn') {
    return (
      <Step center footer={<Cta label="Continue" loading={saving} onPress={onSignedIn} />}>
        <Quill pose="proud" size={130} style={{ alignSelf: 'center' }} />
        <Headline text={`You're signed in${first ? `, ${first}` : ''}.`} highlight="signed in" />
        <Lead>As {session.email}. Your progress is saved to your account.</Lead>
      </Step>
    )
  }

  if (sent) {
    return (
      <Step
        center
        footer={
          <>
            {config.mock && session.completeMockSignIn ? <Cta label="Demo: open the link" icon="link" onPress={() => void session.completeMockSignIn?.(sent)} /> : null}
            <SecondaryCta label="Use a different email" onPress={() => setSent(null)} />
          </>
        }
      >
        <View style={{ alignItems: 'center' }}>
          <View style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: c.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name="mail-unread-outline" size={40} color={c.accent} />
          </View>
        </View>
        <Headline text="Check your inbox." highlight="inbox" />
        <Lead>
          We sent a sign-in link to <Text variant="bodyStrong">{sent}</Text>. Open it on this device and you'll land right back here.
        </Lead>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <ActivityIndicator color={c.accent} />
          <Text tone="muted" variant="callout">
            Waiting for you to open the link…
          </Text>
        </View>
        <Button label="Resend the link" variant="secondary" size="sm" icon="refresh" onPress={() => void send()} style={{ alignSelf: 'flex-start' }} />
      </Step>
    )
  }

  return (
    <Step footer={<Cta label="Email me a sign-in link" disabled={!validEmail(email)} loading={busy} onPress={() => void send()} />}>
      <Quill pose="waving" size={96} />
      <View style={{ gap: space.md }}>
        <Headline text={`${first ? `${first}, let's` : "Let's"} save your progress.`} highlight="save your progress" />
        <Lead>No password. We'll email you a link that signs you in. Use an address brokers might know you by — it becomes the first one your agent protects.</Lead>
      </View>
      <Field
        label="Your email"
        value={email}
        onChangeText={setEmail}
        onSubmitEditing={() => validEmail(email) && void send()}
        placeholder="you@example.com"
        keyboardType="email-address"
        autoCapitalize="none"
        autoComplete="email"
        textContentType="emailAddress"
        autoCorrect={false}
        autoFocus
        error={error}
      />
    </Step>
  )
}

/** Every address brokers might hold. Each gets a confirmation link; letters list only confirmed ones. */
export function EmailsScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const qc = useQueryClient()
  const session = useSession()
  const me = useQuery({
    queryKey: queryKeys.me,
    queryFn: () => api.me(),
    refetchInterval: (q) => (q.state.data?.customer?.knownEmails.some((e) => !e.verifiedAt) ? 3000 : false),
  })
  const emails = me.data?.customer?.knownEmails ?? []
  const suggested = session.email && !emails.some((e) => e.address === session.email) ? session.email : ''
  const [draft, setDraft] = useState('')
  const value = draft || (emails.length === 0 ? suggested : '')
  const add = useMutation({
    mutationFn: (address: string) => api.addEmail(address),
    onSuccess: (next: Me) => {
      qc.setQueryData(queryKeys.me, next)
      setDraft('')
      haptics.success()
    },
  })
  const duplicate = emails.some((e) => e.address === value.trim().toLowerCase())
  const canAdd = validEmail(value) && !duplicate && !add.isPending
  return (
    <Step footer={<Cta label={emails.length ? 'Continue' : 'Add at least one email'} disabled={emails.length === 0} onPress={ctl.next} />}>
      <View style={{ gap: space.md }}>
        <Headline text="Which emails might brokers know you by?" highlight="emails" />
        <Lead>Add every address you've used for shopping, sign-ups or work. We'll send each one a confirmation link, so only you can add it.</Lead>
      </View>
      <View style={{ gap: space.sm }}>
        {emails.map((e, i) => (
          <Reveal key={e.address} delay={i === emails.length - 1 ? 0 : 0}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, paddingHorizontal: space.lg, borderRadius: radius.md, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line }}>
              <Ionicons name={e.verifiedAt ? 'checkmark-circle' : 'time-outline'} size={22} color={e.verifiedAt ? c.group.removed : c.warn} />
              <View style={{ flex: 1 }}>
                <Text variant="bodyStrong" numberOfLines={1}>
                  {e.address}
                </Text>
                <Text variant="caption" tone="muted">
                  {e.verifiedAt ? 'Confirmed' : 'Confirmation link sent — check that inbox'}
                </Text>
              </View>
            </View>
          </Reveal>
        ))}
      </View>
      <View style={{ gap: space.sm }}>
        <Field
          label={emails.length ? 'Add another email' : 'Email address'}
          value={value}
          onChangeText={setDraft}
          onSubmitEditing={() => canAdd && add.mutate(value.trim())}
          placeholder="name@example.com"
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete="email"
          textContentType="emailAddress"
          autoCorrect={false}
          error={duplicate ? 'Already added.' : add.error instanceof Error ? add.error.message : null}
        />
        <Button label="Add email" icon="add" variant="secondary" disabled={!canAdd} loading={add.isPending} onPress={() => add.mutate(value.trim())} style={{ alignSelf: 'flex-start' }} />
      </View>
      <Text variant="caption" tone="faint">
        You can carry on while confirmations arrive. Letters only list confirmed addresses.
      </Text>
    </Step>
  )
}

/** Cloud only: the one-page authorization, signed by typing the full legal name. */
export function AuthorizeScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const qc = useQueryClient()
  const me = useQuery({ queryKey: queryKeys.me, queryFn: () => api.me() })
  const legalName = me.data?.customer?.legalName ?? ctl.data.legalName
  const [typed, setTyped] = useState('')
  const [agree, setAgree] = useState(false)
  const matches = typed.trim().replace(/\s+/g, ' ').toLowerCase() === legalName.trim().replace(/\s+/g, ' ').toLowerCase()
  const sign = useMutation({
    mutationFn: () => api.authorize({ signedName: typed.trim(), agree: true }),
    onSuccess: (next) => {
      qc.setQueryData(queryKeys.me, next)
      haptics.success()
      ctl.next()
    },
  })
  return (
    <Step footer={<Cta label="Sign authorization" icon="create-outline" disabled={!matches || !agree} loading={sign.isPending} onPress={() => sign.mutate()} />}>
      <View style={{ gap: space.md }}>
        <Headline text="Let your agent act for you." highlight="act for you" />
        <Lead>Privacy laws let you name an authorized agent. This one page is what lets Broker Hub write to brokers in your name.</Lead>
      </View>
      <View style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, maxHeight: 320 }}>
        <ScrollView contentContainerStyle={{ padding: space.lg }} nestedScrollEnabled accessibilityLabel="Authorization text">
          <Text variant="callout" selectable>
            {authorizationText(legalName, me.data?.customer?.jurisdiction ?? ctl.data.jurisdiction)}
          </Text>
        </ScrollView>
      </View>
      <Field
        label="Type your full legal name to sign"
        value={typed}
        onChangeText={setTyped}
        placeholder={legalName}
        autoCapitalize="words"
        autoCorrect={false}
        autoComplete="name"
        error={typed.length > 3 && !matches ? `Type it exactly as: ${legalName}` : sign.error instanceof Error ? sign.error.message : null}
        style={matches ? { fontStyle: 'italic', fontSize: 20 } : undefined}
      />
      <Pressable
        role="checkbox"
        aria-checked={agree}
        accessibilityState={{ checked: agree }}
        onPress={() => {
          haptics.select()
          setAgree(!agree)
        }}
        style={{ flexDirection: 'row', gap: space.md, alignItems: 'flex-start' }}
      >
        <View style={{ width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: agree ? c.accent : c.faint, backgroundColor: agree ? c.accent : 'transparent', alignItems: 'center', justifyContent: 'center', marginTop: 1 }}>
          {agree ? <Ionicons name="checkmark" size={16} color={c.accentInk} /> : null}
        </View>
        <Text style={{ flex: 1 }}>I have read this authorization and I sign it electronically. I can revoke it at any time.</Text>
      </Pressable>
    </Step>
  )
}

/** "Your private privacy address is …" */
export function MailboxScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const me = useQuery({ queryKey: queryKeys.me, queryFn: () => api.me(), refetchInterval: (q) => (q.state.data?.customer?.mailbox ? false : 1500) })
  const mailbox = me.data?.customer?.mailbox
  useEffect(() => {
    if (mailbox) haptics.success()
  }, [mailbox])
  if (!mailbox) {
    return (
      <Step center>
        <View style={{ alignItems: 'center', gap: space.lg }} role="progressbar" accessibilityLabel="Creating your private mailbox">
          <Quill pose="thinking" size={130} />
          <ActivityIndicator color={c.accent} />
          <Text tone="muted" center>
            Creating your private mailbox…
          </Text>
        </View>
      </Step>
    )
  }
  const selfMode = config.mode === 'self'
  return (
    <Step center footer={<Cta label="Show me the first letter" onPress={ctl.next} />}>
      <View style={{ alignItems: 'center', gap: space.md }}>
        <Quill pose="proud" size={150} />
        <QuillSays>This is the only address brokers will ever see.</QuillSays>
      </View>
      <View style={{ gap: space.md }}>
        <Text variant="headline" tone="muted" center>
          {selfMode ? 'Your letters go out from' : 'Your private privacy address is'}
        </Text>
        <Reveal delay={200}>
          <View style={{ borderRadius: radius.lg, padding: space.lg, backgroundColor: c.accentSoft, borderWidth: 1, borderColor: c.accent }} accessibilityLabel={`Your privacy address is ${mailbox}`}>
            <Text variant="headline" color={c.accent} center selectable style={{ fontFamily: undefined }}>
              {mailbox}
            </Text>
          </View>
        </Reveal>
        <Reveal delay={500}>
          <Lead>
            {selfMode
              ? 'Replies come back to this mailbox and your agent reads them, so your everyday inbox stays out of it.'
              : 'Letters go out from it, replies come back to it, and your agent reads them. Your real inbox never gets added to another list.'}
          </Lead>
        </Reveal>
      </View>
    </Step>
  )
}
