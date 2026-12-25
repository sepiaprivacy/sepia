import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { SearchHintsInput } from '@sepia/contracts'
import { validBirthDate } from '@sepia/core'
import { api, queryKeys, useAuditOnly } from '../api'
import { Disclosure } from '../components/Disclosure'
import { Text } from '../components/Text'
import { Actions, Button, Field } from '../components/ui'
import { drafts } from '../lib/drafts'
import { haptics } from '../lib/haptics'
import { hasDetails, shortPhones } from '../lib/words'
import { useLayout } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'

/** Typed and not saved, kept while the app is open (lib/drafts.ts). */
const DRAFT = 'details'

const split = (s: string, sep: string) =>
  s
    .split(sep)
    .map((x) => x.trim())
    .filter(Boolean)

/** "03/14/1988" or "1988-03-14" -> "1988-03-14"; null when it is not a real date of birth. */
export function parseBirthDate(input: string): string | null {
  const s = input.trim()
  const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  const iso = us ? `${us[3]}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}` : s
  return validBirthDate(iso) ? iso : null
}
const showDate = (iso: string | null | undefined) => (iso ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}` : '')

/**
 * The optional people-search details: what helps your agent recognize your listings, and the birth details a few
 * sites' opt-outs require. Each field shows its disclosure from the field registry. `focus` opens with that field
 * first (from an "add your birth year" task). `setup` is the sign-up step: no full date of birth, and one button that
 * saves what was filled in and moves on.
 */
export function DetailsForm({ focus, onDone, setup = false }: { focus?: 'birthYear' | 'birthDate'; onDone?: () => void; setup?: boolean }) {
  const qc = useQueryClient()
  const { wide } = useLayout()
  const auditOnly = useAuditOnly()
  const saved = useQuery({ queryKey: queryKeys.hints, queryFn: () => api.searchHints() })
  const [kept] = useState(() => drafts.get<Record<'birthYear' | 'birthDate' | 'pastCities' | 'relatives' | 'otherNames' | 'phones', string>>(DRAFT))
  const [birthYear, setBirthYear] = useState(kept?.birthYear ?? '')
  const [birthDate, setBirthDate] = useState(kept?.birthDate ?? '')
  const [pastCities, setPastCities] = useState(kept?.pastCities ?? '')
  const [relatives, setRelatives] = useState(kept?.relatives ?? '')
  const [otherNames, setOtherNames] = useState(kept?.otherNames ?? '')
  const [phones, setPhones] = useState(kept?.phones ?? '')
  const [loaded, setLoaded] = useState(!!kept)
  const [typed, setTyped] = useState(!!kept)
  const typing = (set: (v: string) => void) => (v: string) => (setTyped(true), set(v))
  useEffect(() => {
    if (typed) drafts.set(DRAFT, { birthYear, birthDate, pastCities, relatives, otherNames, phones })
  }, [typed, birthYear, birthDate, pastCities, relatives, otherNames, phones])

  useEffect(() => {
    if (!saved.data || loaded) return
    const h = saved.data
    setBirthYear(h.birthYear ? String(h.birthYear) : '')
    setBirthDate(showDate(h.birthDate))
    setPastCities((h.pastCities ?? []).map((p) => (p.region ? `${p.city}, ${p.region}` : p.city)).join('; '))
    setRelatives((h.relatives ?? []).join(', '))
    setOtherNames((h.otherNames ?? []).join(', '))
    setPhones((h.phones ?? []).join(', '))
    setLoaded(true)
  }, [saved.data, loaded])

  const yearOk = birthYear.trim() === '' || /^(19|20)\d{2}$/.test(birthYear.trim())
  const dateIso = birthDate.trim() ? parseBirthDate(birthDate) : null
  const dateOk = birthDate.trim() === '' || !!dateIso
  const clash = !!dateIso && /^\d{4}$/.test(birthYear.trim()) && dateIso.slice(0, 4) !== birthYear.trim()

  const save = useMutation({
    mutationFn: () => {
      const input: SearchHintsInput = {
        birthYear: dateIso ? Number(dateIso.slice(0, 4)) : birthYear.trim() ? Number(birthYear.trim()) : null,
        birthDate: dateIso,
        pastCities: split(pastCities, ';').map((p) => {
          const [city, region] = p.split(',').map((x) => x.trim())
          return { city: city!, ...(region ? { region } : {}) }
        }),
        relatives: split(relatives, ',').filter((r) => r.length >= 2),
        otherNames: split(otherNames, ',').filter((r) => r.length >= 2),
        phones: split(phones, ',').filter((p) => p.replace(/\D/g, '').length >= 7),
      }
      return api.saveSearchHints(input)
    },
    onSuccess: () => {
      drafts.drop(DRAFT)
      setTyped(false)
      haptics.success()
      void qc.invalidateQueries({ queryKey: queryKeys.hints })
      void qc.invalidateQueries({ queryKey: queryKeys.peopleSearch })
      void qc.invalidateQueries({ queryKey: queryKeys.dashboard })
      if (setup) onDone?.()
    },
  })

  const short = shortPhones(phones)
  // Clearing everything that was saved is a change to save. Skipping it would keep what the person just took out.
  const cleared = hasDetails(saved.data)
  const empty = !cleared && ![birthYear, birthDate, pastCities, relatives, otherNames, phones].some((v) => v.trim())

  const birthYearField = (
    <View key="birthYear" style={{ gap: space.sm }}>
      <Field label="Birth year" value={birthYear} onChangeText={typing(setBirthYear)} keyboardType="number-pad" placeholder="1988" maxLength={4} autoFocus={focus === 'birthYear'} error={!yearOk ? 'Four digits, like 1988.' : clash ? 'Does not match the year of your date of birth.' : null} />
      <Disclosure field="birthYear" open={focus === 'birthYear'} />
    </View>
  )
  const birthDateField = (
    <View key="birthDate" style={{ gap: space.sm }}>
      <Field label="Date of birth (optional)" value={birthDate} onChangeText={typing(setBirthDate)} keyboardType="numbers-and-punctuation" placeholder="MM/DD/YYYY" maxLength={10} autoFocus={focus === 'birthDate'} error={dateOk ? null : 'Use MM/DD/YYYY, like 03/14/1988.'} />
      <Disclosure field="birthDate" open={focus === 'birthDate'} />
    </View>
  )

  return (
    <View style={{ gap: space.xxl }}>
      {/* A full date of birth is only for a site's opt-out form, and an audit submits none. */}
      {setup || auditOnly ? birthYearField : focus === 'birthDate' ? [birthDateField, birthYearField] : [birthYearField, birthDateField]}
      <View style={{ gap: space.sm }}>
        <Field label="Places you lived before" value={pastCities} onChangeText={typing(setPastCities)} placeholder="Portland, OR; Fresno, CA" help="City and state, separated by semicolons." />
        <Disclosure field="pastCities" />
      </View>
      <View style={{ gap: space.sm }}>
        <Field label="Relatives’ names" value={relatives} onChangeText={typing(setRelatives)} placeholder="Riley Example, Sam Example" help="As a people-search site might list them, separated by commas." autoCapitalize="words" />
        <Disclosure field="relatives" />
      </View>
      <View style={{ gap: space.sm }}>
        <Field label="Other names" value={otherNames} onChangeText={typing(setOtherNames)} placeholder="Jordan Example-Smith" help="A maiden name, nickname or earlier name of the same person, separated by commas. Each must share the first name or the surname." autoCapitalize="words" />
        <Disclosure field="otherNames" />
      </View>
      <View style={{ gap: space.sm }}>
        <Field label="Phone numbers" value={phones} onChangeText={typing(setPhones)} keyboardType="phone-pad" placeholder="(510) 555-0142" help="Separated by commas." error={short.length ? `${short.join(', ')} is too short for a phone number. Include the area code.` : null} />
        <Disclosure field="phones" />
      </View>
      {setup ? (
        <Button size="lg" label={empty ? 'Skip for now' : 'Save and continue'} variant={empty ? 'secondary' : 'primary'} loading={save.isPending} disabled={!yearOk || !!short.length || (!empty && !loaded)} onPress={() => (empty ? onDone?.() : save.mutate())} style={wide ? { alignSelf: 'flex-start' } : undefined} />
      ) : (
        <Actions>
          <Button label={save.isSuccess && !save.isPending ? 'Saved' : 'Save details'} loading={save.isPending} disabled={!yearOk || !dateOk || clash || !!short.length} onPress={() => save.mutate()} />
          {onDone ? <Button label="Close" variant="ghost" onPress={onDone} /> : null}
        </Actions>
      )}
      {save.isSuccess && !setup ? (
        <Text variant="callout" tone="muted" role="status">
          {save.data.ruledOut ? `${save.data.ruledOut} listing${save.data.ruledOut === 1 ? '' : 's'} did not fit and ${save.data.ruledOut === 1 ? 'is' : 'are'} no longer shown. ` : ''}The listings are in a new order now. Scan again to also search the places and names you added.
        </Text>
      ) : null}
      {save.error ? (
        <Text variant="callout" tone="danger" role="alert">
          {save.error instanceof Error ? save.error.message : 'Could not save.'}
        </Text>
      ) : null}
    </View>
  )
}
