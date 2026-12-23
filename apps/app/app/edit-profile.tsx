import { useEffect, useMemo, useState } from 'react'
import { ScrollView, View } from 'react-native'
import { router, Stack } from 'expo-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { COUNSEL_REVIEWED } from '@sepia/brand'
import { LAWS, type JurisdictionId } from '@sepia/core'
import { api, ApiError, queryKeys, useMe } from '../src/api'
import { useAuthGate } from '../src/auth/guard'
import { Disclosure } from '../src/components/Disclosure'
import { Screen } from '../src/components/Screen'
import { DocumentText, Sheet } from '../src/components/Sheet'
import { Text } from '../src/components/Text'
import { Actions, Button, Checkbox, Field, Loading, Notice, Row, Rows, Section } from '../src/components/ui'
import { needsAuthorization } from '../src/lib/config'
import { haptics } from '../src/lib/haptics'
import { placeFor, placeOf, placesFor } from '../src/onboarding/places'
import { memberFirstName, useProfile } from '../src/profile/ProfileProvider'
import { ViewingBanner } from '../src/profile/ProfileSwitcher'
import { space } from '../src/theme/tokens'

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
const tidy = (s: string) => s.trim().replace(/\s+/g, ' ')

/**
 * Correct the details letters use, for the active profile: where the person lives (saved at once), and the legal
 * name. A name change is signed for: the authorization names the person, so the new name is saved together with a
 * signature on the text that carries it, never before.
 */
export default function EditProfile() {
  const gate = useAuthGate()
  const me = useMe(!gate)
  const { viewing, activeId } = useProfile()
  const them = activeId && viewing ? memberFirstName(viewing) : null
  if (gate) return gate
  const customer = me.data?.customer
  return (
    <>
      <Stack.Screen options={{ title: 'Edit details' }} />
      {me.isPending ? (
        <Loading />
      ) : !customer?.legalName || !customer.jurisdiction ? (
        <Screen width="column" topInset={false} title="Edit details">
          <Notice tone="warn">There is no name and place on this profile yet. Finish setup first.</Notice>
          <Button label="Go to setup" onPress={() => router.replace('/onboarding')} style={{ alignSelf: 'flex-start' }} />
        </Screen>
      ) : (
        <Screen width="column" topInset={false} top={<ViewingBanner />} title={them ? `${them}'s details` : 'Your details'} subtitle="What the letters say about who and where.">
          <Place city={customer.city ?? ''} jurisdiction={customer.jurisdiction} region={customer.region} who={them} />
          <Name current={customer.legalName} signed={needsAuthorization && !!customer.authorizedAt} who={them} />
        </Screen>
      )}
    </>
  )
}

function Place({ city: savedCity, jurisdiction: saved, region: savedRegion, who }: { city: string; jurisdiction: JurisdictionId; region: string | null; who: string | null }) {
  const qc = useQueryClient()
  const [city, setCity] = useState(savedCity)
  const [jurisdiction, setJurisdiction] = useState<JurisdictionId>(saved)
  const [region, setRegion] = useState(savedRegion)
  const [query, setQuery] = useState('')
  const [picking, setPicking] = useState(false)
  const list = useMemo(() => placesFor(query), [query])
  const place = placeFor(jurisdiction, region)
  const save = useMutation({
    mutationFn: () => api.editProfile({ jurisdiction, city: city.trim() || null, region: placeOf(jurisdiction, region).region ?? null, country: placeOf(jurisdiction, region).country ?? null }),
    onSuccess: (next) => {
      haptics.success()
      qc.setQueryData(queryKeys.me, next)
      void qc.invalidateQueries({ queryKey: queryKeys.dashboard })
      void qc.invalidateQueries({ queryKey: queryKeys.firstLetters })
    },
  })
  const law = LAWS[jurisdiction]
  const moved = place?.key !== placeFor(saved, savedRegion)?.key
  const changed = moved || city.trim() !== savedCity.trim()
  return (
    <Section title={who ? `Where ${who} lives` : 'Where you live'}>
        <Field label="City (optional)" value={city} onChangeText={setCity} placeholder="e.g. Springfield" help={`Tells ${who ?? 'you'} apart from people with the same name.`} autoComplete="postal-address-locality" textContentType="addressCity" />
        <Row
          role="button"
          label={place?.label ?? law.place}
          detail={law.binding ? `Your letters name the ${law.name}.${COUNSEL_REVIEWED ? '' : ' A lawyer has not reviewed Sepia’s law table yet.'}` : 'Sepia has no privacy law on file for this place, so letters are polite requests.'}
          value={picking ? 'Close' : 'Change'}
          accessibilityLabel={`State or country: ${place?.label ?? law.place}. ${picking ? 'Close the list' : 'Change'}`}
          onPress={() => setPicking(!picking)}
          last
        />
        {picking ? (
          <View style={{ gap: space.md }}>
            <Field label="Search" value={query} onChangeText={setQuery} placeholder="State or country" autoCorrect={false} autoCapitalize="none" />
            <ScrollView nestedScrollEnabled style={{ maxHeight: 320 }} role="radiogroup" accessibilityLabel="Where you live">
              <Rows>
                {list.map((l) => {
                  const on = place?.key === l.key
                  return (
                    <Row
                      key={l.key}
                      role="radio"
                      checked={on}
                      label={l.label}
                      detail={l.detail}
                      value={on ? 'Current' : undefined}
                      onPress={() => {
                        setJurisdiction(l.jurisdiction)
                        setRegion(l.region)
                        setPicking(false)
                      }}
                    />
                  )
                })}
              </Rows>
              {list.length ? null : <Text tone="muted">No place by that name. Try the full name of the state or country.</Text>}
            </ScrollView>
          </View>
        ) : null}
        <Disclosure field={['place', 'jurisdiction']} />
        {moved ? (
          <Notice>Letters not sent yet will go under the rules of the new place. Letters already sent stay as they were sent.</Notice>
        ) : null}
        <Button label="Save" disabled={!changed} loading={save.isPending} onPress={() => save.mutate()} style={{ alignSelf: 'flex-start' }} />
        {save.isSuccess && !changed ? (
          <Text variant="caption" tone="muted" role="status">
            Saved.
          </Text>
        ) : null}
        {save.error ? (
          <Text variant="caption" tone="danger" role="alert">
            {save.error instanceof Error ? save.error.message : 'Could not save. Try again.'}
          </Text>
        ) : null}
    </Section>
  )
}

function Name({ current, signed, who }: { current: string; signed: boolean; who: string | null }) {
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(current)
  const [typed, setTyped] = useState('')
  const [agree, setAgree] = useState(false)
  const [formerNote, setFormerNote] = useState<string | null>(null)
  const next = tidy(name)
  const words = next.split(' ').filter(Boolean)
  const valid = next.length >= 2 && next.length <= 120 && words.length >= 2 && next !== current
  // The text for the new name, fetched once the name looks complete (a name is never put in a URL).
  const preview = useQuery({ queryKey: ['authorization-preview', next], queryFn: () => api.previewAuthorization(next), enabled: open && signed && valid, staleTime: 60_000 })
  useEffect(() => {
    setTyped('')
    setAgree(false)
  }, [next])
  const signer = preview.data?.signerName ?? ''
  const matches = !signed || (!!signer && norm(typed) === norm(signer))
  const change = useMutation({
    mutationFn: () => api.changeName(signed ? { legalName: next, signedName: typed.trim(), agree: true, textHash: preview.data!.textHash } : { legalName: next }),
    onSuccess: (me) => {
      haptics.success()
      qc.setQueryData(queryKeys.me, me)
      void qc.invalidateQueries()
      setFormerNote(current)
      setOpen(false)
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'authorization_changed') void preview.refetch()
    },
  })
  const keepFormer = useMutation({
    mutationFn: async (former: string) => {
      const hints = await api.searchHints()
      const names = [...new Set([...(hints.otherNames ?? []), former])].slice(0, 5)
      await api.saveSearchHints({ otherNames: names })
    },
    onSuccess: () => setFormerNote(null),
  })
  return (
    <Section title="Legal name">
        <Text variant="bodyStrong" selectable>
          {current}
        </Text>
        <Text variant="caption" tone="muted">
          {signed
            ? `This is the name in the signed authorization, so it is locked. Changing it needs a new signature for the new name. Letters already sent keep the old one.`
            : 'This is the name on the letters. Letters already sent keep the name they were sent with.'}
        </Text>
        {formerNote ? (
          <Notice
           
            action={
              <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' }}>
                <Button label="Yes, keep it as a former name" size="sm" variant="secondary" loading={keepFormer.isPending} onPress={() => keepFormer.mutate(formerNote)} />
                <Button label="No, it was a typo" size="sm" variant="ghost" onPress={() => setFormerNote(null)} />
              </View>
            }
          >
            The name is changed. Listings found under the old name are no longer treated as {who ? 'theirs' : 'yours'}, and people-search sites are searched again under the new one. Did {who ?? 'you'} really go by “{formerNote}”? Then keep it as a former name: later searches look for it too, and on the People-search screen you can say which of the earlier listings are {who ? 'theirs' : 'yours'}.
            {keepFormer.error ? ` ${keepFormer.error instanceof Error ? keepFormer.error.message : 'It could not be saved. Try again.'}` : ''}
          </Notice>
        ) : null}
        {!open ? (
          <Button label="Change the legal name" size="sm" variant="secondary" onPress={() => setOpen(true)} style={{ alignSelf: 'flex-start' }} />
        ) : (
          <View style={{ gap: space.md }}>
            <Field label="New full legal name" value={name} onChangeText={setName} autoCapitalize="words" autoCorrect={false} help="As on official records, with the last name." />
            {signed && valid ? (
              preview.data ? (
                <>
                  <Text variant="caption" tone="muted">
                    The authorization for the new name. It replaces the one in force when you sign.
                  </Text>
                  <Sheet padded>
                    <Text variant="callout" selectable>
                      {preview.data.text}
                    </Text>
                  </Sheet>
                  <Field label={who ? 'Type your own full legal name to sign' : 'Type the new name to sign'} value={typed} onChangeText={setTyped} placeholder={signer} autoCapitalize="words" autoCorrect={false} error={typed.length > 3 && !matches ? `Type it exactly as: ${signer}` : null} />
                  <Checkbox checked={agree} onChange={setAgree}>
                    <Text variant="callout">I have read this authorization and I sign it electronically.</Text>
                  </Checkbox>
                </>
              ) : preview.error ? (
                <Notice tone="danger">The authorization for the new name could not be loaded. Try again.</Notice>
              ) : (
                <Loading label="Loading the authorization" />
              )
            ) : null}
            <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' }}>
              <Button label={signed ? 'Sign and change the name' : 'Change the name'} disabled={!valid || !matches || (signed && (!agree || !preview.data))} loading={change.isPending} onPress={() => change.mutate()} />
              <Button
                label="Cancel"
                variant="ghost"
                onPress={() => {
                  setOpen(false)
                  setName(current)
                }}
              />
            </View>
            {change.error ? (
              <Notice tone="danger">
                {change.error instanceof Error ? change.error.message : 'Could not change the name. Try again.'}
              </Notice>
            ) : null}
          </View>
        )}
    </Section>
  )
}
