import { useState } from 'react'
import { View } from 'react-native'
import { router } from 'expo-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, queryKeys, useRefresh } from '../api'
import { renewsAt } from '../billing/offer'
import { useBilling } from '../billing/useBilling'
import { usePendingCode } from '../billing/useRedeemCode'
import { Text } from '../components/Text'
import { Button, Link } from '../components/ui'
import { AfterSaid, type After } from '../asks/After'
import { Wrong } from '../frame/Answered'
import { Question } from '../asks/Question'
import { lookAt, restSaid } from '../lib/asks'
import { haptics } from '../lib/haptics'
import { AUDIT_ONLY_NOTE, codeFailed, NOT_FOR_SALE, NOT_IN_THIS_APP } from '../lib/words'
import { Platform } from 'react-native'
import type { HomeView } from './useHome'

/**
 * The one thing there is to do, under the names: the step that is left, or the one question that would help most. Never both, and never
 * a list. Everything else is behind one line.
 */
export function Next({ home }: { home: HomeView }) {
  const [after, setAfter] = useState<After | null>(null)
  const { said, asks, customer, facts } = home
  const step = customer?.onboardingStep
  if (said.state === 'unsigned') {
    if (step === 'authorize' || step === 'emails') return <Do label="Read and sign" note="One page, about two minutes. Nothing is sent before you sign." onPress={() => router.push({ pathname: '/onboarding', params: { step: 'authorize' } })} />
    return <Do label={step === 'mailbox' || step === 'approve' ? 'Read the first letter' : 'Finish setup'} note="Nothing is sent before you say so." onPress={() => router.push('/onboarding')} />
  }
  if (said.state === 'free') return <Free name={facts.name} />
  if (said.state === 'audit_only') return <Text tone="muted">{AUDIT_ONLY_NOTE}</Text>
  if (said.state === 'withdrawn') return <Do label="Read it and sign again" onPress={() => router.push('/authorization')} />
  if (said.state === 'paused') return <Resume />
  if (said.state === 'stopped') return null
  if (said.state === 'not_searched') return <Search />
  if (said.state === 'nothing' && !facts.setUp && !facts.standing.noPlan && !facts.auditOnly) return <Do label="Finish setup" note="Then we also write to the companies that sell what they know about you." onPress={() => router.push('/onboarding')} />
  // While our own side stands still, nothing else is asked, unless the work stops without it.
  if (said.state === 'trouble' && asks.one?.rank !== 1) return null
  if (!asks.one && !asks.rest && !after) return null
  return (
    <View style={{ gap: 10 }}>
      {after ? <AfterSaid after={after} onBack={() => setAfter(null)} /> : null}
      {/* The sentence and the names above say all of this question already: only the way to the pages is left. */}
      {asks.one?.kind === 'approve_pages' ? <Do label={lookAt(asks.one.pages.length)} note={`Each one is shown to you before we ask for it.${home.lettersGo ? ' Letters go out meanwhile.' : ''}`} onPress={() => router.push({ pathname: '/help-us', params: { ask: asks.one!.key } })} /> : asks.one ? <Question key={asks.one.key} ask={asks.one} onDone={setAfter} /> : null}
      {asks.rest ? <Link label={restSaid(asks.rest, !!asks.one)} onPress={() => router.push('/help-us')} style={{ marginBottom: -10 }} /> : null}
    </View>
  )
}

const Do = ({ label, note, onPress, loading }: { label: string; note?: string; onPress: () => void; loading?: boolean }) => (
  <View style={{ gap: 12 }}>
    <Button label={label} loading={loading} onPress={onPress} style={{ alignSelf: 'flex-start' }} />
    {note ? (
      <Text variant="small" tone="muted">
        {note}
      </Text>
    ) : null}
  </View>
)

function Resume() {
  const refresh = useRefresh()
  const go = useMutation({
    mutationFn: () => api.resumeAgent(),
    onSuccess: () => {
      haptics.success()
      void refresh()
    },
  })
  return (
    <View style={{ gap: 12 }}>
      <Do label="Start again" loading={go.isPending} onPress={() => go.mutate()} />
      <Wrong error={go.error} />
    </View>
  )
}

function Search() {
  const qc = useQueryClient()
  const go = useMutation({ mutationFn: () => api.startScan(), onSuccess: (r) => qc.setQueryData(queryKeys.peopleSearch, r) })
  return (
    <View style={{ gap: 12 }}>
      <Do label="Search now" loading={go.isPending} onPress={() => go.mutate()} />
      <Wrong error={go.error} otherwise="The search could not be started. Try again." />
    </View>
  )
}

/** The audit is free. Having the pages taken down is not: what it costs stands right under the button, or that it cannot be had here. */
function Free({ name }: { name: string | null }) {
  const billing = useBilling()
  const code = usePendingCode()
  const price = billing.prices.find((p) => p.people === 1)?.total
  const them = name ? 'their' : 'your'
  return (
    <View style={{ gap: 12 }}>
      {billing.shut ? <Text tone="muted">{NOT_IN_THIS_APP}</Text> : <Button label={billing.byCode ? 'Use a code' : 'Have them taken down'} onPress={() => router.push('/plan')} style={{ alignSelf: 'flex-start' }} />}
      {code?.error ? <Text variant="small">{codeFailed(code.error)}</Text> : null}
      {billing.shut ? null : (
        <Text variant="small" tone="muted">
          {billing.byCode ? `${NOT_FOR_SALE} ` : price ? `${renewsAt(price, Platform.OS).replace(' a year', ' a year for one person')} ` : ''}We cannot promise that every site obeys. We show {name ?? 'you'} what each one did.
        </Text>
      )}
      <Link label={`Or ask each site ${name ? 'directly' : 'yourself'}, for nothing`} says={`The sites' own removal pages, for ${them} listings`} onPress={() => router.push({ pathname: '/search/[id]', params: { id: 'newest' } })} />
    </View>
  )
}
