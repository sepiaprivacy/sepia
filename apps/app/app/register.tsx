import { useEffect, useState } from 'react'
import { Redirect, router, useLocalSearchParams } from 'expo-router'
import { brand } from '@sepia/brand'
import { AuthForm } from '../src/auth/AuthForm'
import { useRedirectIfSignedIn } from '../src/auth/guard'
import { rules } from '../src/billing/rules'
import { cleanCode, memory, parseIntent, type Intent } from '../src/auth/memory'
import { COVERAGE_LABEL } from '../src/data/brokerFacts'
import { AUDIT_SITES } from '../src/data/fieldSites'
import { Loading } from '../src/components/ui'
import { usePlansStand, useWaitlistClosed, WaitlistLetter } from '../src/waitlist'

const COPY: Record<Intent | 'default', { title: string; lead: string }> = {
  default: {
    title: brand.tagline,
    lead: `Sepia has ${COVERAGE_LABEL} companies on its list that sell people's names, addresses and habits. Create your account to see where you are listed. With a plan, your agent asks them to delete you.`,
  },
  audit: {
    title: 'Check where you are listed.',
    lead: `Create your account and the audit starts as soon as you give your name and where you live, before you sign anything. Sepia searches ${AUDIT_SITES.length} people-search sites and shows you what it finds, with screenshots.`,
  },
  protect: {
    title: 'Take your name off the market.',
    lead: 'Create your account. With a plan, your agent writes to every broker on its list that takes email, in your name, reads the replies and follows up on each request.',
  },
  family: {
    title: 'Protect your whole household.',
    lead: 'Start with your own account. With Sepia Family you then invite the adults in your home and add your children: up to 4 people, each with their own agent.',
  },
}

/**
 * /register?intent=audit|protect|family — the first thing a new visitor does.
 * /register?code=… brings an access code (`?code=` with nothing after it only opens the field). It is read once, kept
 * on this device through the sign-in link, and taken out of the address, so it is in no history, bookmark or referrer.
 * The iPhone app takes no code (src/billing/rules.ts): such a link stays in the browser there (deploy/Caddyfile), and
 * one that gets here anyway only signs up.
 */
export default function Register() {
  const params = useLocalSearchParams<{ intent?: string; next?: string; plan?: string; code?: string }>()
  const intent = parseIntent(params.intent)
  const redirect = useRedirectIfSignedIn()
  const waitlist = useWaitlistClosed()
  const plans = usePlansStand()
  const [linked] = useState(() => rules.codes && params.code !== undefined)
  const [code, setCode] = useState(() => (rules.codes ? cleanCode(params.code) : ''))
  const [read, setRead] = useState(!linked)
  useEffect(() => {
    void memory.setIntent(intent)
  }, [intent])
  useEffect(() => {
    if (!linked) return
    void (async () => {
      if (code) await memory.setCode({ code, use: false })
      router.setParams({ code: undefined })
      setRead(true)
    })()
    // Once, for the address this page was opened with.
  }, [])
  if (!read) return <Loading />
  // Signed in already: the code waits in the field on Your plan. It is used when they press the button, not by a link.
  if (redirect) return code ? <Redirect href="/plan" /> : redirect
  if (waitlist === null) return <Loading />
  const toSignIn = () => {
    // A code typed or brought here goes along: after signing in it waits on Your plan.
    if (code.trim()) void memory.setCode({ code, use: false })
    const next = params.next ?? (code.trim() ? '/plan' : undefined)
    router.replace({ pathname: '/sign-in', params: next ? { next } : {} })
  }
  if (waitlist) {
    // Sign-ups are closed (src/waitlist): collect the email instead of creating an account.
    const plan = params.plan === 'sepia' || params.plan === 'family' ? params.plan : intent === 'family' ? 'family' : intent === 'protect' ? 'sepia' : intent === 'audit' ? 'free' : null
    return <WaitlistLetter plan={plan} onSignIn={toSignIn} />
  }
  const copy = COPY[intent ?? 'default']
  return (
    <AuthForm
      mode="register"
      title={copy.title}
      lead={copy.lead}
      shape={intent === 'audit' ? 'lens' : undefined}
      next={params.next ?? null}
      onSwitchMode={toSignIn}
      // In the beta every plan is free, so there is no code to ask for.
      code={!rules.codes || (plans === 'beta' && !code) ? undefined : { value: code, onChange: setCode, open: linked }}
    />
  )
}
