import { View } from 'react-native'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError, queryKeys, useAuthorization } from '../../api'
import { SignSheet, useSignature } from '../../components/Signature'
import { Busy, Button, Notice } from '../../components/ui'
import { EmailList } from '../../profile/EmailList'
import { Text } from '../../components/Text'
import { noLettersEmailWarning } from '../../lib/format'
import { haptics } from '../../lib/haptics'
import { useLayout } from '../../theme/ThemeProvider'
import { space } from '../../theme/tokens'
import { DetailsForm } from '../../profile/DetailsForm'
import { inkName, MADE_UP_BUT_YOURS } from '../../ink/read'
import { signatureLines } from '../../ink/scene'
import { Cta, Headline, Lead, Opening, Step } from '../components'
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
      <Text variant="small" tone="muted">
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
