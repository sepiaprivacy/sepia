import { View } from 'react-native'
import { WANTS_SAID, wantsFirst, type PeopleSearchAttempt, type PeopleSearchReport, type SearchSite } from '@sepia/contracts'
import { useOpenLink } from '../components/Linked'
import { Text } from '../components/Text'
import { Link } from '../components/ui'
import { listed, moment } from '../lib/say'
import { Cap, Laid, Lines, Marked, Shown, TextSheet, usePad } from './sheets'

const OUTCOME: Record<PeopleSearchAttempt['outcome'], string> = { found: 'It listed people.', none: 'It said that it has nobody.', captcha_failed: 'It asked for a human check.', blocked: 'It refused to let us look.', failed: 'We could not read its answer.' }

/** What one site was asked that day and what it said. */
export function Asked({ s, now, bare }: { s: SearchSite; now?: PeopleSearchReport; /** Its name stands over it already. */ bare?: boolean }) {
  const pad = usePad()
  return (
    <View>
      {bare ? null : <Cap title={s.name}>{s.at ? moment(s.at) : 'Not searched that day.'}</Cap>}
      {s.attempts.length ? (
        <View style={{ gap: 16 }}>
          {s.attempts.map((a) => (
            <Laid key={a.id} label={a.label}>
              <View style={{ paddingHorizontal: pad, paddingVertical: 20, gap: 10 }}>
                <Text variant="heading" role={undefined}>
                  {a.ours ? 'Our own browser was down.' : wantsFirst(a) ? WANTS_SAID[wantsFirst(a)!] : (OUTCOME[a.outcome] ?? 'We tried it.')}
                </Text>
                {a.answer ? <Marked text={`“${a.answer}”`} marks={[a.answer]} /> : null}
                <Lines rows={[['Searched for', a.nameSent === false ? `${a.label}. The search was never sent.` : a.label], ['Time', moment(a.finishedAt)]]} />
                <Lines mono rows={[['Address', (a.finalUrl ?? a.startUrl).replace(/^https?:\/\/(www\.)?/, '')], ...(a.screenshotSha256 ? [['sha256', a.screenshotSha256] as const] : [])]} />
              </View>
              {a.screenshotUrl ? (
                <Shown path={a.screenshotUrl} label={`The page ${s.name} showed for ${a.label}`} />
              ) : (
                <Text variant="small" tone="muted" style={{ paddingHorizontal: pad, paddingBottom: 20 }}>
                  {a.screenshotSha256 ? 'The picture is deleted after 30 days. The date, the address and its fingerprint stay.' : 'No picture was taken.'}
                </Text>
              )}
            </Laid>
          ))}
        </View>
      ) : (
        <TextSheet>
          <Text>{s.unanswered.length ? `Planned and not answered: ${listed(s.unanswered)}.` : 'There is no full record of this search.'}</Text>
        </TextSheet>
      )}
      <Yourself siteId={s.siteId} site={s.name} now={now} />
    </View>
  )
}

/** The site's own page to ask for a removal: free, and open to anybody. */
export function Yourself({ siteId, site, now }: { siteId: string; site: string; now?: PeopleSearchReport }) {
  const open = useOpenLink()
  const url = now?.sites.find((s) => s.siteId === siteId)?.optOutUrl
  return url && /^https:/.test(url) ? <Link label={`Ask ${site} yourself`} onPress={() => void open(url)} style={{ marginTop: 12 }} /> : null
}
