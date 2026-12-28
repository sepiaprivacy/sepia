import { useEffect, useState } from 'react'
import { Redirect, router, useLocalSearchParams } from 'expo-router'
import { MAX_PEOPLE } from '@sepia/core'
import { AuthForm } from '../src/auth/AuthForm'
import { useRedirectIfSignedIn } from '../src/auth/guard'
import { rules } from '../src/billing/rules'
import { cleanCode, memory, parseIntent, parsePeople, type Intent } from '../src/auth/memory'
import { COVERAGE_LABEL } from '../src/data/brokerFacts'
import { AUDIT_SITES } from '../src/data/fieldSites'
import { Loading } from '../src/components/ui'
import { OnPaper } from '../src/ink/Frame'
import { usePlansStand, useWaitlistClosed, WaitlistLetter } from '../src/waitlist'

const COPY: Record<Intent | 'default', { title: string; quiet: string; lead: string }> = {
  default: {
    title: 'Stop being sold.',
    quiet: 'Create your account.',
    lead: `Sepia has ${COVERAGE_LABEL} companies on its list that sell people's names, addresses and habits. See where you are listed. With a plan, your agent asks them to delete you.`,
  },
  audit: {
    title: 'See what',
    quiet: 'a stranger can find.',
    lead: `Create your account and the audit starts as soon as you give your name and where you live, before you sign anything. Sepia searches ${AUDIT_SITES.length} people-search sites and shows you what it finds, with screenshots.`,
  },
  protect: {
    title: 'Take your name',
    quiet: 'off the market.',
    lead: 'Create your account. With a plan, your agent writes to every broker on its list that takes email, in your name, reads the replies and follows up on each request.',
  },
  people: {
    title: 'One plan,',
    quiet: 'for you and the people you add.',
    lead: `Start with your own account. Then you add people to your plan, up to ${MAX_PEOPLE} in total: adults join with their own login, and you manage children and adults you care for. Each person has their own agent.`,
  },
}

/**
 * /register?intent=audit|protect|people: the first thing a new visitor does. `&people=3`: how many they looked at a plan for.
 * /register?code=… brings an access code (`?code=` with nothing after it only opens the field). It is read once, kept
 * on this device through the sign-in link, and taken out of the address, so it is in no history, bookmark or referrer.
 * The iPhone app takes no code (src/billing/rules.ts): such a link stays in the browser there (deploy/Caddyfile), and
 * one that gets here anyway only signs up.
 */
export default function Register() {
  const params = useLocalSearchParams<{ intent?: string; next?: string; plan?: string; people?: string; code?: string }>()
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
  const people = parsePeople(params.people)
  useEffect(() => {
    if (intent || people) void memory.setPeople(people)
  }, [intent, people])
  useEffect(() => {
    if (!linked) return
    void (async () => {
      if (code) await memory.setCode({ code, use: false })
      router.setParams({ code: undefined })
      setRead(true)
    })()
    // Once, for the address this page was opened with.
  }, [])
  const wait = (
    <OnPaper>
      <Loading />
    </OnPaper>
  )
  if (!read) return wait
  // Signed in already: the code waits in the field on Your plan. It is used when they press the button, not by a link.
  if (redirect) return code ? <Redirect href="/plan" /> : redirect
  if (waitlist === null) return wait
  const toSignIn = () => {
    // A code typed or brought here goes along: after signing in it waits on Your plan.
    if (code.trim()) void memory.setCode({ code, use: false })
    const next = params.next ?? (code.trim() ? '/plan' : undefined)
    router.replace({ pathname: '/sign-in', params: next ? { next } : {} })
  }
  if (waitlist) {
    // Sign-ups are closed (src/waitlist): collect the email instead of creating an account.
    // `family` is what the list calls a plan for more than one person.
    const plan = params.plan === 'sepia' || params.plan === 'family' ? params.plan : intent === 'people' ? 'family' : intent === 'protect' ? 'sepia' : intent === 'audit' ? 'free' : null
    return <WaitlistLetter plan={plan} onSignIn={toSignIn} />
  }
  const copy = COPY[intent ?? 'default']
  return (
    <AuthForm
      mode="register"
      title={copy.title}
      quiet={copy.quiet}
      lead={copy.lead}
      scene={intent === 'audit' ? { kind: 'shape', shape: 'lens', words: 'records' } : undefined}
      next={params.next ?? null}
      onSwitchMode={toSignIn}
      // In the beta every plan is free, so there is no code to ask for.
      code={!rules.codes || (plans === 'beta' && !code) ? undefined : { value: code, onChange: setCode, open: linked }}
    />
  )
}
