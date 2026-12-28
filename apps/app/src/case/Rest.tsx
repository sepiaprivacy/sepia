import { useState } from 'react'
import { Pressable, View } from 'react-native'
import type { PeopleSearchReport, PeopleSearchSiteRow } from '../api'
import { Searches } from '../components/SiteProof'
import { Text } from '../components/Text'
import { byDay, dayHead, dayOf, plans, rest, timeline, type About, type Line } from '../lib/case'
import { time } from '../lib/format'
import { hasProof, siteResult } from '../lib/search-proof'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'
import { Link, Subheading } from './parts'

/** The sites without a listing, by what they did, each open to the proof of its search. */
export function OtherSites({ d, about }: { d: PeopleSearchReport; about: About }) {
  return (
    <View style={{ gap: space.xl, maxWidth: 660 }}>
      {rest(d).map((g) => {
        // The server's own words about a result, limits included: said once for all sites they are true for.
        const notes = [...new Set(g.sites.map((s) => s.note).filter(Boolean))]
        return (
          <View key={g.kind} style={{ gap: space.sm }}>
            <Subheading>{g.title}</Subheading>
            {(notes.length ? notes : ['']).map((note) => {
              const sites = g.sites.filter((s) => (s.note || '') === note || (!s.note && note === notes[0]))
              return (
                <View key={note} style={{ gap: space.xs }}>
                  {note ? <Text tone="muted">{sites.length > 1 ? note.replace(/^This site cannot/, 'These sites cannot').replace('so it is not', 'so they are not') : note}</Text> : null}
                  <View>
                    {sites.map((s, i) => (
                      <SiteLine key={s.siteId} site={s} about={about} first={i === 0} />
                    ))}
                  </View>
                </View>
              )
            })}
          </View>
        )
      })}
    </View>
  )
}

function SiteLine({ site: s, about, first }: { site: PeopleSearchSiteRow; about: About; first: boolean }) {
  const { c } = useTheme()
  const [open, setOpen] = useState(false)
  const when = s.searchedAt && s.status !== 'pending' && s.status !== 'skipped' ? `Searched ${dayOf(s.searchedAt, about.now)}` : ''
  const line = (hot: boolean) => (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', alignContent: 'center', columnGap: space.lg, minHeight: 44 }}>
      <Text style={{ textDecorationLine: hot ? 'underline' : 'none', flexShrink: 1 }}>{s.name}</Text>
      <Text tone="muted">{when}</Text>
    </View>
  )
  return (
    <View style={{ borderTopWidth: first ? 0 : 1, borderTopColor: c.line }}>
      {hasProof(s) ? (
        <Pressable role="button" aria-expanded={open} accessibilityLabel={`${s.name}. ${siteResult(s, about.name).label}. ${when}. Proof of the search`} onPress={() => setOpen(!open)}>
          {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => line(pressed || !!hovered || open)}
        </Pressable>
      ) : (
        line(false)
      )}
      {open ? (
        <View style={{ paddingLeft: space.lg, marginBottom: space.lg, borderLeftWidth: 1, borderLeftColor: c.lineStrong }}>
          <Searches site={s} />
        </View>
      ) : null}
    </View>
  )
}

/** Steps shown before the rest is asked for. */
const FIRST = 12

/** What is planned, and everything that was done and why, day by day in the reader's own time. */
export function WhatWeDid({ d, about }: { d: PeopleSearchReport; about: About }) {
  const [all, setAll] = useState(false)
  const done = timeline(d, about)
  const ahead = plans(about)
  const days = byDay(all || done.length <= FIRST + 2 ? done : done.slice(0, FIRST))
  return (
    <View style={{ gap: space.xl, maxWidth: 760 }}>
      {ahead.length ? <Day head="Coming up" lines={ahead} /> : null}
      {days.map((x) => (
        <Day key={x.day} head={dayHead(x.day, about.now)} lines={x.lines} clock />
      ))}
      {days.flatMap((x) => x.lines).length < done.length ? <Link label={`Show ${done.length - FIRST} more`} onPress={() => setAll(true)} /> : null}
    </View>
  )
}

function Day({ head, lines, clock }: { head: string; lines: readonly Line[]; clock?: boolean }) {
  const { large } = useLayout()
  return (
    <View style={{ gap: space.md }}>
      <Subheading>{head}</Subheading>
      <View role="list" style={{ gap: space.md }}>
        {lines.map((l) => (
          <View key={l.id} role="listitem" style={{ flexDirection: large ? 'column' : 'row', columnGap: space.lg }}>
            {clock ? (
              <Text tone="muted" style={large ? undefined : { width: 76, fontVariant: ['tabular-nums'] }}>
                {time(l.at)}
              </Text>
            ) : null}
            <View style={large ? undefined : { flex: 1 }}>
              <Text>
                {l.what}
                {l.result ? ` ${l.result}` : ''}
              </Text>
              {l.why ? <Text tone="muted">{l.why}</Text> : null}
            </View>
          </View>
        ))}
      </View>
    </View>
  )
}
