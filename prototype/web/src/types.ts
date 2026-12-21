export type Group = 'removed' | 'waiting' | 'queued' | 'needs_you' | 'stuck' | 'off'

export interface Totals {
  brokers_known: number
  requests: number
  removed: number
  waiting: number
  queued: number
  needs_you: number
  stuck: number
  off: number
  overdue: number
  sent: number
  confirmed_deleted: number
  no_record: number
  opted_out: number
}

export interface Schedule {
  cadence: 'off' | 'daily' | 'weekly'
  weekday: number
  hour: number
  minute: number
  send: boolean
  inbox: boolean
  limit: number
  next_run: number | null
  installed: boolean
}

export interface LastRun {
  at: number
  ok: boolean
  code: number | null
  argv: string[]
  seconds: number
  output: string
}

export interface PersonInfo {
  id: string
  name: string
  place: string
  city: string
  region: string
  country: string
  email: string
  set_up: boolean
  source: 'operator' | 'invite' | 'self'
  mailbox_ready: boolean
}

export interface RequestItem {
  ref: string
  broker: string
  site: string
  state: string
  label: string
  group: Group
  law: string
  sent_at: number
  due_at: number
  reminded_at: number
  overdue: boolean
  via: string
  subject?: string
  log: { date: string; text: string }[]
}

export interface NeedItem {
  ref: string | null
  broker: string
  kind: string
  title: string
  prompt: string
}

export interface Snapshot {
  v: number
  generated_at: number
  person: PersonInfo
  schedule: Schedule
  last_run: LastRun | null
  first_letters_held: boolean
  totals: Totals
  needs_you: NeedItem[]
  requests: RequestItem[]
}

export type Summary = Pick<Snapshot, 'v' | 'generated_at' | 'person' | 'schedule' | 'last_run' | 'totals'> & { needs_you_count: number }
