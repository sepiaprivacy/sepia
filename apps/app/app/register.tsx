import { useEffect } from 'react'
import { router, useLocalSearchParams } from 'expo-router'
import { brand } from '@sepia/brand'
import { AuthForm } from '../src/auth/AuthForm'
import { useRedirectIfSignedIn } from '../src/auth/guard'
import { memory, parseIntent, type Intent } from '../src/auth/memory'
import { COVERAGE_LABEL } from '../src/data/brokerFacts'
import { AUDIT_SITES } from '../src/data/fieldSites'
import { Loading } from '../src/components/ui'
import { useWaitlistClosed, WaitlistLetter } from '../src/waitlist'

const COPY: Record<Intent | 'default', { title: string; lead: string }> = {
  default: {
    title: brand.tagline,
    lead: `Sepia has ${COVERAGE_LABEL} companies on its list that sell people's names, addresses and habits. Create your account, and your agent starts asking them to delete yours.`,
  },
  audit: {
    title: 'Check where you are listed.',
    lead: `Create your account and the audit starts as soon as you give your name and where you live, before you sign anything. Sepia searches ${AUDIT_SITES.length} people-search sites and shows you what it finds, with screenshots.`,
  },
  protect: {
    title: 'Take your name off the market.',
    lead: 'Create your account. Your agent writes to every broker on its list that takes email, in your name, reads the replies and follows up on each request.',
  },
  family: {
    title: 'Protect your whole household.',
    lead: 'Start with your own account. Then invite the adults in your home and add your children: up to 4 people, each with their own agent.',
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
    return <WaitlistLetter plan={plan} onSignIn={toSignIn} />
  }
  const copy = COPY[intent ?? 'default']
  return <AuthForm mode="register" title={copy.title} lead={copy.lead} shape={intent === 'audit' ? 'lens' : undefined} next={params.next ?? null} onSwitchMode={toSignIn} />
}
