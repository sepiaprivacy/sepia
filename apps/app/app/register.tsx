import { useEffect } from 'react'
import { router, useLocalSearchParams } from 'expo-router'
import { AuthForm } from '../src/auth/AuthForm'
import { AuthShell } from '../src/auth/AuthShell'
import { useRedirectIfSignedIn } from '../src/auth/guard'
import { memory, parseIntent, type Intent } from '../src/auth/memory'
import { REGISTRY } from '../src/data/brokerFacts'
import { Loading } from '../src/components/ui'
import { useWaitlistClosed, WaitlistForm } from '../src/waitlist'

const COPY: Record<Intent | 'default', { eyebrow: string; title: string; lead: string }> = {
  default: {
    eyebrow: 'Create your account',
    title: 'Make data brokers forget you.',
    lead: `${REGISTRY.brokers} registered data brokers sell people's names, addresses and habits. Create your account, and your agent starts making them delete yours.`,
  },
  audit: {
    eyebrow: 'Free audit',
    title: 'See who is selling your data.',
    lead: `Create your account to run your free audit: an estimate of how many of the ${REGISTRY.brokers} registered brokers hold a file on you, and what the law makes them do about it. No card.`,
  },
  protect: {
    eyebrow: 'Sepia Privacy',
    title: 'Take your name off the market.',
    lead: 'Create your account. Your agent writes to every registered broker in your name, answers their excuses, and keeps you removed.',
  },
  family: {
    eyebrow: 'Sepia Family',
    title: 'Protect your whole household.',
    lead: "Start with your own account. Then invite the adults in your home and add your children: up to 4 people, each with their own agent.",
  },
}

/** /register?intent=audit|protect|family — the first thing a new visitor does. */
export default function Register() {
  const params = useLocalSearchParams<{ intent?: string; next?: string; plan?: string }>()
  const intent = parseIntent(params.intent)
  const redirect = useRedirectIfSignedIn()
  const waitlist = useWaitlistClosed()
  useEffect(() => {
    void memory.setIntent(intent)
  }, [intent])
  if (redirect) return redirect
  if (waitlist === null) return <Loading />
  const toSignIn = () => router.replace({ pathname: '/sign-in', params: params.next ? { next: params.next } : {} })
  if (waitlist) {
    // Sign-ups are closed (src/waitlist): collect the email instead of creating an account.
    const plan = params.plan === 'sepia' || params.plan === 'family' ? params.plan : intent === 'family' ? 'family' : intent === 'protect' ? 'sepia' : intent === 'audit' ? 'free' : null
    return (
      <AuthShell eyebrow="Waitlist" title="Sepia is opening soon." lead={`${REGISTRY.brokers} registered data brokers sell people's names, addresses and habits. Leave your email and we'll tell you when your agent can start on yours.`}>
        <WaitlistForm plan={plan} onSignIn={toSignIn} />
      </AuthShell>
    )
  }
  const copy = COPY[intent ?? 'default']
  return (
    <AuthShell eyebrow={copy.eyebrow} title={copy.title} lead={copy.lead}>
      <AuthForm mode="register" next={params.next ?? null} onSwitchMode={toSignIn} />
    </AuthShell>
  )
}
