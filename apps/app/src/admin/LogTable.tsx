import type { AdminLogRow } from '@sepia/contracts'
import { A, CustomerLink, Exactly, None, siteAt, State, Table } from './parts'
import { LOG_KIND, outcome, plain } from './words'

export function LogTable({ name, rows, customer = true, empty }: { name: string; rows: readonly AdminLogRow[]; /** false: they are all about one customer. */ customer?: boolean; empty: string }) {
  return (
    <Table
      name={name}
      rows={rows}
      id={(_, i) => i}
      empty={empty}
      cols={[
        { head: 'Time', cell: (r) => <Exactly at={r.at} /> },
        { head: 'What', cell: (r) => LOG_KIND[r.kind] ?? plain(r.kind) },
        { head: 'Site', cell: (r) => (r.site ? <A to={siteAt(r.site)}>{r.siteName ?? r.site}</A> : <None />) },
        { head: 'Outcome', cell: (r) => (r.outcome ? <State is={outcome(r.outcome)} /> : <None />) },
        { head: 'Why', cell: (r) => (r.reason ? plain(r.reason) : <None />) },
        ...(customer ? [{ head: 'Customer', num: true, cell: (r: AdminLogRow) => <CustomerLink n={r.customer} /> }] : []),
      ]}
    />
  )
}
