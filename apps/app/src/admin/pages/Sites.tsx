import { router, useLocalSearchParams } from 'expo-router'
import { ADMIN_SITE_KINDS } from '@sepia/contracts'
import { Button } from '../../components/ui'
import { admin } from '../client'
import { A, Choose, Find, Head, Loaded, None, Since, siteAt, State, Table, Trend, useAdmin, When } from '../parts'
import { brokenSince, pickSites } from '../sites'
import { CHECK_RESULT, KIND, SITE_STATE, SITE_STATES, tries } from '../words'

export function Sites() {
  const f = useLocalSearchParams<{ state?: string; kind?: string; q?: string }>()
  const set = (v: { state?: string; kind?: string; q?: string }) => router.setParams(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x || undefined])))
  const q = useAdmin(['sites'], () => admin.sites(), { every: 5 * 60_000 })
  return (
    <>
      <Head title="Sites" note="From the tries made for customers in the last 14 days, and the daily check." />
      <Loaded q={q}>
        {(s) => {
          const rows = pickSites(s.sites, f)
          return (
            <>
              {s.checksOn ? null : <p className="quiet">Daily site checks are off. Set SITE_CHECKS=on on the server to turn them on.</p>}
              <div className="states" role="group" aria-label="State">
                <button type="button" aria-pressed={!f.state} onClick={() => set({ state: '' })}>
                  All<b>{s.sites.length}</b>
                </button>
                {SITE_STATES.map((x) => (
                  <button key={x} type="button" aria-pressed={f.state === x} onClick={() => set({ state: x })}>
                    {SITE_STATE[x].label}
                    <b>{s.counts[x]}</b>
                  </button>
                ))}
              </div>
              <div className="filters">
                <Find label="Name or address" value={f.q ?? ''} onChange={(v) => set({ q: v })} />
                <Choose label="Kind" value={f.kind ?? ''} all="All kinds" options={ADMIN_SITE_KINDS.map((id) => ({ id, label: KIND[id] }))} onChange={(v) => set({ kind: v })} />
                {f.q || f.kind || f.state ? <Button label="Clear" variant="ghost" size="sm" onPress={() => set({ state: '', kind: '', q: '' })} /> : null}
              </div>
              <div className="list">
                <p className="quiet small" role="status">
                  {rows.length === 1 ? '1 site' : `${rows.length} sites`}
                </p>
                <Table
                  name="Sites"
                  rows={rows}
                  id={(x) => x.key}
                  empty="No site fits these filters."
                  cols={[
                    { head: 'Site', cell: (x) => <><A to={siteAt(x.key)}>{x.name}</A>{x.domain ? <div className="quiet small">{x.domain}</div> : null}</> },
                    { head: 'State', cell: (x) => <State is={SITE_STATE[x.state]} /> },
                    { head: 'Since', cell: (x) => <Since is={brokenSince(x)} /> },
                    { head: 'Opt-out form', cell: (x) => (x.optOut ? <State is={SITE_STATE[x.optOut.state]} /> : <None />) },
                    { head: 'Last worked', cell: (x) => <When at={x.lastSuccessAt} /> },
                    { head: 'Last failed', cell: (x) => <When at={x.lastFailureAt} /> },
                    { head: '7 days', num: true, cell: (x) => tries(x.days7) },
                    { head: '30 days', num: true, cell: (x) => tries(x.days30) },
                    { head: 'Trend', cell: (x) => (x.trend ? <Trend is={x.trend} /> : <None />) },
                    { head: 'Last check', cell: (x) => (x.check ? <><When at={x.check.at} /><div className="quiet small">{x.check.result === 'our_error' ? 'Our last visit failed' : CHECK_RESULT[x.check.result].label}</div></> : x.kind === 'broker_form' ? <span className="quiet">Not checked</span> : <When at={null} />) },
                  ]}
                />
              </div>
              {s.unknown.length ? (
                <section className="list">
                  <h2>Not in our catalog</h2>
                  <p className="quiet">These turned up in web searches and look like people-search sites. Only the address is kept, not who was searched for.</p>
                  <Table
                    name="Sites not in our catalog"
                    rows={s.unknown}
                    id={(x) => x.domain}
                    empty="None."
                    cols={[
                      { head: 'Site', cell: (x) => x.domain },
                      { head: 'Searches', num: true, cell: (x) => String(x.seen) },
                      { head: 'First seen', cell: (x) => <When at={x.firstSeenAt} /> },
                      { head: 'Last seen', cell: (x) => <When at={x.lastSeenAt} /> },
                    ]}
                  />
                </section>
              ) : null}
            </>
          )
        }}
      </Loaded>
    </>
  )
}
