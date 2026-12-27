import { useEffect, useState } from 'react'
import { Platform, View } from 'react-native'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError, queryKeys, useAuthorization } from '../../api'
import { SignSheet, useSignature } from '../../components/Signature'
import { Busy, Button, Notice } from '../../components/ui'
import { EmailList } from '../../profile/EmailList'
import { Text } from '../../components/Text'
import { config } from '../../lib/config'
import { addressSize, noLettersEmailWarning } from '../../lib/format'
import { haptics } from '../../lib/haptics'
import { useLayout, useTheme } from '../../theme/ThemeProvider'
import { space } from '../../theme/tokens'
import { DetailsForm } from '../../profile/DetailsForm'
import { inkName, MADE_UP_BUT_YOURS } from '../../ink/read'
import { signatureLines } from '../../ink/scene'
import { Cta, Headline, Lead, Opening, Pair, Reveal, SecondaryCta, Step } from '../components'
import type { OnboardingController } from '../state'
import { useWho } from '../subject'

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
    // The sign every address has, made of the name the letters carry.
    <Step scene={{ kind: 'large', lines: ['@'], words: { mine: ctl.data.legalName } }} ink="low" footer={<Cta label={emails.length ? 'Continue' : 'Continue without an email'} variant={emails.length ? 'primary' : 'secondary'} onPress={ctl.next} />}>
      <Opening>
        <Headline small text="Which emails should" quiet={`${who.dep ? `${who.first}'s` : 'your'} letters list?`} />
        <Lead>
          {who.dep
            ? `Brokers file people by email. Listing an address ${who.first} has used helps a broker find the record, and it tells that broker the address. Add only the ones you want in the letters. If ${who.first} has none, carry on.`
            : 'Brokers file people by email. Listing an address helps a broker find your record, and it tells that broker the address. Add only the ones you want in your letters.'}
        </Lead>
      </Opening>
      <EmailList signInOffer={!who.dep} />
      {noEmail ? (
        <Notice tone="warn">{noEmail}</Notice>
      ) : null}
      <Text variant="callout" tone="muted">
        Letters list an address only once it is confirmed. You can add or remove addresses later in Settings.
      </Text>
    </Step>
  )
}

/** Asked of everyone, all optional: the facts that tell this person apart from others with the same name. */
export function DetailsScreen({ ctl, onDone }: { ctl: OnboardingController; onDone: () => void }) {
  const who = useWho(ctl.data.legalName)
  return (
    // Their own line among the others: telling the two apart is what this step is for.
    <Step scene={{ kind: 'line', text: inkName(ctl.data.legalName) }} read={{ label: MADE_UP_BUT_YOURS(who.dep) }} ink="low">
      <Opening>
        <Headline small text="Help us find" quiet={`the right ${who.dep ? who.first : 'you'}.`} />
        <Lead>{ctl.auditOnly ? 'Other people may share your name. Anything you add here helps tell your listings from theirs. It is all optional, and you can change it later.' : `Other people may share ${who.dep ? `${who.first}'s` : 'your'} name. Anything you add here helps us remove the right listings and ask you fewer questions. It's all optional, and you can change it later.`}</Lead>
      </Opening>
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
  const qc = useQueryClient()
  const who = useWho(ctl.data.legalName)
  const doc = useAuthorization()
  const signer = doc.data?.signerName ?? ''
  const signature = useSignature(signer)
  const sign = useMutation({
    mutationFn: (signedName: string) => api.authorize({ signedName, agree: true, textHash: doc.data!.textHash }),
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
  const { wide } = useLayout()
  // What is typed on the line stands large on the ink, set in the words that are being signed. A phone has no room for
  // three lines of it: there the whole name stands on one, with nothing made up beside it.
  const typed = wide ? signatureLines(signature.typed) : []
  const words = doc.data ? { text: doc.data.text } : 'legal'
  const written = !wide && signature.typed.trim()
  return (
    <Step
      scene={written ? { kind: 'line', text: signature.typed.trim().replace(/\s+/g, ' ').slice(0, 60), alone: true } : typed.length ? { kind: 'large', lines: typed, words, fine: true } : { kind: 'shape', shape: 'page', words }}
      read={doc.data ? { label: typed.length ? 'Your name, in the words you are signing.' : 'The words you are signing.', quiet: true } : undefined}
      ink="low"
      footer={<Cta label={who.dep ? `Sign for ${who.first}` : 'Sign authorization'} disabled={!doc.data || !signer} loading={sign.isPending} onPress={() => signature.attempt(sign.mutate)} />}
    >
      <Opening>
        {who.dep ? <Headline small text={`Sign for ${who.first}.`} /> : <Headline small text="Let your agent" quiet="act for you." />}
        <Lead>
          {who.dep
            ? `This page lets Sepia write to brokers in ${who.first}'s name. You sign it with your own legal name, and you can withdraw it at any time in Settings.`
            : 'This one page is what lets Sepia write to brokers in your name. Sepia keeps the exact text you sign, and you can withdraw it at any time in Settings.'}
        </Lead>
      </Opening>
      {who.dep && doc.data && !signer ? (
        <Notice tone="warn">
          Finish setting up your own profile first: your saved legal name is what you sign with for {who.first}.
        </Notice>
      ) : null}
      {doc.error ? (
        <Notice tone="danger" action={<Button label="Try again" size="sm" variant="secondary" onPress={() => void doc.refetch()} />}>
          The authorization could not be loaded.
        </Notice>
      ) : null}
      {doc.data ? (
        <SignSheet
          text={doc.data.text}
          signature={signature}
          label={who.dep ? 'Type your own full legal name to sign' : 'Type your full legal name to sign'}
          hint={who.dep ? `As saved on your profile: ${signer}` : `This is the name on your letters: ${signer}. If it is misspelled, go back and fix it before you sign.`}
          error={signError}
        >
          {who.dep
            ? `I may act for ${who.first}, as this authorization says. I have read it and I sign it electronically on ${who.first}'s behalf.`
            : 'I have read this authorization and I sign it electronically.'}
        </SignSheet>
      ) : doc.error ? null : (
        <View style={{ paddingVertical: space.xl }}>
          <Busy label="Loading the authorization" />
        </View>
      )}
    </Step>
  )
}

/** How long the mailbox screen waits before it says something is wrong and offers a way out. */
const MAILBOX_PATIENCE_MS = 25_000

/** The private address letters are sent from, once it exists. */
export function MailboxScreen({ ctl }: { ctl: OnboardingController }) {
  const { c } = useTheme()
  const who = useWho(ctl.data.legalName)
  const me = useQuery({ queryKey: queryKeys.me, queryFn: () => api.me(), refetchInterval: (q) => (q.state.data?.customer?.mailbox ? false : 1500) })
  const mailbox = me.data?.customer?.mailbox
  const step = me.data?.customer?.onboardingStep
  const { wide, width } = useLayout()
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
        scene={{ kind: 'line', text: '' }}
        footer={
          blocked ? (
            <Cta label={blocked === 'authorize' ? 'Go to the authorization' : 'Go back to your details'} onPress={() => ctl.go(blocked)} />
          ) : slow ? (
            <Pair>
              <Cta label="Try again" onPress={() => void me.refetch()} />
              <SecondaryCta label="Go back" onPress={() => ctl.go(ctl.steps.includes('authorize') ? 'authorize' : 'details')} />
            </Pair>
          ) : undefined
        }
      >
        <View style={{ gap: space.lg }} role={blocked || slow ? undefined : 'progressbar'} accessibilityLabel={blocked || slow ? undefined : 'Creating the private mailbox'}>
          {blocked ? <Headline small text="One step" quiet="is still open." /> : slow ? <Headline small text="This is taking" quiet="longer than it should." /> : <Headline small text={`Creating ${who.your}`} quiet="private mailbox…" />}
          {blocked || slow ? (
            <Lead>
              {blocked === 'authorize'
                ? `The authorization is not signed yet, so ${who.your} mailbox cannot be created.`
                : blocked
                  ? 'A step before this one is not finished yet.'
                  : `${who.Your} mailbox is not ready yet. Nothing is lost. Try again, or go back a step.`}
            </Lead>
          ) : (
            <View style={{ flexDirection: 'row', justifyContent: 'center' }}>
              <Busy label="This takes a few seconds" />
            </View>
          )}
        </View>
      </Step>
    )
  }
  const selfMode = config.mode === 'self'
  return (
    <Step scene={{ kind: 'line', text: mailbox }} fills page="ready" footer={<Cta label="Show me the first letter" onPress={ctl.next} />}>
      {selfMode ? <Headline small text="Your letters go out" quiet="from this address." /> : <Headline small text={`${who.Your} private`} quiet="Sepia address." />}
      <Reveal delay={200}>
        <View style={{ borderTopWidth: 1, borderBottomWidth: 1, borderColor: c.line, paddingVertical: space.xl }} accessibilityLabel={`The privacy address is ${mailbox}`}>
          {/* An address on the hosted domain has 39 characters: it gets smaller before it breaks, and is never cut off. */}
          <Text mono selectable center style={{ width: '100%', fontSize: addressSize(mailbox, width, wide), lineHeight: 28, letterSpacing: -0.4, ...(Platform.OS === 'web' ? ({ overflowWrap: 'anywhere' } as object) : {}) }}>
            {mailbox}
          </Text>
        </View>
      </Reveal>
      <Lead>
        {selfMode
          ? 'Letters ask brokers to reply to this mailbox, and your agent reads the replies there.'
          : `Letters go out from it and ask brokers to reply to it, so brokers have no reason to write to ${who.dep ? `${who.first}'s` : 'your'} own inbox. The letters themselves list only the email addresses you chose, so brokers can find the records.`}
      </Lead>
    </Step>
  )
}
