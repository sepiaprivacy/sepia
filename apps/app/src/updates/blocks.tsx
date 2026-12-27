import { View } from 'react-native'
import type { UpdateLine, UpdateMessage, UpdateSection } from '@sepia/contracts'
import { balanced, Text } from '../components/Text'
import { nf } from '../lib/format'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { radius, space } from '../theme/tokens'
import { InkPanel, ListGlobe, MarksKey } from './ListPanel'

// A message as the app shows it: the same parts, in the same order, as the email (apps/api/src/notice-email.ts).

/** Two tones: ink, then grey. The site's headline. */
export function TwoTone({ headline: [a, b], center }: { headline: [string, string]; center?: boolean }) {
  const { wide } = useLayout()
  const size = wide ? { fontSize: 44, lineHeight: 47, letterSpacing: -1.2 } : { fontSize: 34, lineHeight: 37, letterSpacing: -0.9 }
  return (
    <Text variant="display" center={center} style={[size, balanced]}>
      {a}
      {b ? (
        <Text variant="display" role="none" tone="faint" style={size}>
          {'\n'}
          {b}
        </Text>
      ) : null}
    </Text>
  )
}

/** A thin line that fills up as far as the number goes: never full before all of it is done. */
export function Fill({ n, of }: { n: number; of: number }) {
  const { c } = useTheme()
  const part = n >= of ? 100 : n <= 0 ? 0 : Math.min(99, Math.max(1, Math.round((n / of) * 100)))
  return (
    <View aria-hidden style={{ height: 3, flexDirection: 'row', backgroundColor: c.sunken2 }}>
      <View style={{ width: `${part}%`, backgroundColor: c.ink }} />
    </View>
  )
}

const spokenLine = (l: UpdateLine) => (l.was !== undefined ? `${l.text}: ${l.was} on day one, ${l.n} today` : `${l.label ? `${l.label}: ` : ''}${l.n === null ? '' : `${l.n}${l.of ? ` of ${l.of}` : ''} `}${l.text}`)

/** Numbers and what they count, a hairline between. */
export function Lines({ lines }: { lines: UpdateLine[] }) {
  const { c } = useTheme()
  const { large, scale } = useLayout()
  const parts = lines.some((l) => l.of)
  return (
    <View role="list">
      {lines.map((l, i) => {
        const rule = !l.of && i < lines.length - 1
        return (
          <View key={i} role="listitem" accessible accessibilityLabel={spokenLine(l)} style={{ paddingBottom: l.of ? space.sm : 0 }}>
            <View style={{ flexDirection: large ? 'column' : 'row', alignItems: large ? 'flex-start' : 'baseline', gap: large ? 0 : space.md, paddingVertical: 10, borderBottomWidth: rule ? 1 : 0, borderBottomColor: c.line }}>
              {l.n === null ? null : (
                <Text variant="mono" style={{ fontSize: 17, lineHeight: 23, minWidth: large ? undefined : (parts ? 112 : 46) * scale }}>
                  {nf(l.n)}
                  {l.of ? (
                    <Text variant="mono" tone="faint">
                      {' '}
                      of {nf(l.of)}
                    </Text>
                  ) : null}
                </Text>
              )}
              <Text variant="callout" style={large ? undefined : { flex: 1 }}>
                {l.label ? `${l.label}: ` : ''}
                {l.text}
              </Text>
            </View>
            {l.of ? <Fill n={l.n ?? 0} of={l.of} /> : null}
          </View>
        )
      })}
    </View>
  )
}

/** Day one beside today. */
function Compare({ lines }: { lines: UpdateLine[] }) {
  const { c } = useTheme()
  const { scale } = useLayout()
  const col = { width: 72 * scale, textAlign: 'right' as const }
  return (
    <View>
      <View aria-hidden style={{ flexDirection: 'row', paddingBottom: space.sm }}>
        <View style={{ flex: 1 }} />
        <Text variant="mono" tone="faint" style={col}>
          Day one
        </Text>
        <Text variant="mono" tone="faint" style={col}>
          Today
        </Text>
      </View>
      {lines.map((l, i) => (
        <View key={i} accessible accessibilityLabel={spokenLine(l)} style={{ flexDirection: 'row', alignItems: 'baseline', paddingVertical: 10, borderTopWidth: 1, borderTopColor: c.line }}>
          <Text variant="callout" style={{ flex: 1 }}>
            {l.text}
          </Text>
          {l.was === undefined ? null : (
            <Text variant="mono" tone="faint" style={[col, { fontSize: 17, lineHeight: 23 }]}>
              {nf(l.was)}
            </Text>
          )}
          <Text variant="mono" style={[col, { fontSize: 17, lineHeight: 23 }]}>
            {l.n === null ? '' : nf(l.n)}
          </Text>
        </View>
      ))}
    </View>
  )
}

/** What went out, line by line, as a machine prints it. */
function Receipt({ lines }: { lines: UpdateLine[] }) {
  const { c } = useTheme()
  const { large, scale } = useLayout()
  return (
    <View style={{ borderWidth: 1, borderColor: c.line, borderRadius: radius.sm, paddingHorizontal: space.lg, paddingVertical: space.md }}>
      {lines.map((l, i) => (
        <View key={i} accessible accessibilityLabel={spokenLine(l)} style={{ flexDirection: large ? 'column' : 'row', gap: large ? 0 : space.md, paddingVertical: 5 }}>
          <Text variant="mono" tone="muted" style={large ? undefined : { width: 84 * scale }}>
            {l.label}
          </Text>
          <Text variant="mono" style={large ? undefined : { flex: 1 }}>
            {l.n === null ? '' : `${nf(l.n)} `}
            {l.text}
          </Text>
        </View>
      ))}
    </View>
  )
}

/** Two dated moments: before, quiet; after, on ink. */
export function Change({ before, after }: { before: UpdateLine; after: UpdateLine }) {
  const { c } = useTheme()
  const { large } = useLayout()
  const text = { fontWeight: '500' as const, fontSize: 18, lineHeight: 24 }
  return (
    <View style={{ flexDirection: large ? 'column' : 'row' }}>
      <View accessible style={{ flex: large ? undefined : 1, backgroundColor: c.sunken, padding: space.lg, paddingBottom: space.xl, gap: space.lg }}>
        <Text variant="mono" tone="muted">
          {before.label}
        </Text>
        <Text tone="muted" style={text}>
          {before.text}
        </Text>
      </View>
      <View accessible style={{ flex: large ? undefined : 1, backgroundColor: c.accent, padding: space.lg, paddingBottom: space.xl, gap: space.lg }}>
        <Text variant="mono" color={c.accentInk} style={{ opacity: 0.7 }}>
          {after.label}
        </Text>
        <Text color={c.accentInk} style={text}>
          {after.text}
        </Text>
      </View>
    </View>
  )
}

/** Days to wait for, each set large. */
export function Dates({ lines, onInk }: { lines: UpdateLine[]; onInk?: boolean }) {
  const { c } = useTheme()
  const size = onInk ? { fontSize: 34, lineHeight: 40, letterSpacing: -1 } : { fontSize: 24, lineHeight: 30, letterSpacing: -0.6 }
  return (
    <View>
      {lines.map((l, i) => (
        <View key={i} accessible accessibilityLabel={spokenLine(l)} style={{ paddingTop: i ? space.lg : 0, paddingBottom: i < lines.length - 1 ? space.lg : 0, borderTopWidth: i ? 1 : 0, borderTopColor: c.line, gap: space.xs }}>
          <Text variant="mono" style={size}>
            {l.label}
          </Text>
          <Text variant="callout" tone="muted">
            {l.n === null ? '' : `${nf(l.n)} `}
            {l.text}
          </Text>
        </View>
      ))}
    </View>
  )
}

/** One number as the site sets its largest. */
function Figure({ lines: [first, ...rest] }: { lines: UpdateLine[] }) {
  if (!first) return null
  return (
    <View style={{ gap: space.xl }}>
      <View accessible accessibilityLabel={spokenLine(first)} style={{ alignItems: 'center', gap: space.sm }}>
        <Text variant="figure" style={{ fontSize: 120, lineHeight: 120 }}>
          {first.n === null ? '' : nf(first.n)}
        </Text>
        <Text variant="headline" role="none" center>
          {first.text}
        </Text>
      </View>
      {rest.length ? <Lines lines={rest} /> : null}
    </View>
  )
}

function Block({ section: s }: { section: UpdateSection }) {
  if (s.look === 'receipt') return <Receipt lines={s.lines} />
  if (s.look === 'change' && s.lines[0] && s.lines[1]) return <Change before={s.lines[0]} after={s.lines[1]} />
  return (
    <View style={{ gap: space.sm }}>
      <Text variant="headline" tone="faint" style={{ fontSize: 17 }}>
        {s.title}
      </Text>
      {s.look === 'dates' ? <Dates lines={s.lines} /> : s.lines.some((l) => l.was !== undefined) ? <Compare lines={s.lines} /> : <Lines lines={s.lines} />}
    </View>
  )
}

/** A whole message. `headline`: false where the page has set it already. */
export function MessageView({ message: m, headline = true }: { message: UpdateMessage; headline?: boolean }) {
  const { wide } = useLayout()
  const hero = m.marks ? null : (m.sections.find((s) => s.look === 'figure') ?? m.sections.find((s) => s.look === 'dates') ?? null)
  const others = m.sections.filter((s) => s !== hero)
  const leads = (s: UpdateSection) => s.look === 'receipt' || s.look === 'change'
  return (
    <View style={{ gap: space.xl }}>
      {headline ? (
        <View style={{ gap: space.md }}>
          <TwoTone headline={m.headline} />
          <Text tone="muted">{m.intro}</Text>
        </View>
      ) : null}
      {m.marks ? (
        <InkPanel>
          {m.before ? (
            <View style={{ flexDirection: 'row', gap: wide ? space.xl : space.md }}>
              {([['Day one', m.before], ['Today', m.marks]] as const).map(([label, marks]) => (
                <View key={label} style={{ flex: 1, gap: space.sm }}>
                  <ListGlobe marks={marks} />
                  <Text variant="mono" tone="muted" center>
                    {label}
                  </Text>
                </View>
              ))}
            </View>
          ) : (
            <View style={{ width: '100%', maxWidth: 520, alignSelf: 'center' }}>
              <ListGlobe marks={m.marks} />
            </View>
          )}
          <View style={{ marginTop: space.lg }}>
            <MarksKey marks={m.marks} links={false} />
          </View>
        </InkPanel>
      ) : hero ? (
        <InkPanel style={{ paddingVertical: space.xxl }}>{hero.look === 'figure' ? <Figure lines={hero.lines} /> : <Dates lines={hero.lines} onInk />}</InkPanel>
      ) : null}
      {others.filter(leads).map((s) => (
        <Block key={s.title} section={s} />
      ))}
      {m.paragraphs.length ? (
        <View style={{ gap: space.md }}>
          {m.paragraphs.map((p) => (
            <Text key={p}>{p}</Text>
          ))}
        </View>
      ) : null}
      {others.filter((s) => !leads(s)).map((s) => (
        <Block key={s.title} section={s} />
      ))}
      {m.after?.map((t) => (
        <Text key={t} variant="callout" tone="muted">
          {t}
        </Text>
      ))}
    </View>
  )
}

