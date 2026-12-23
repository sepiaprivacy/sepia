// scripts/dev.sh is the documented way to start a self-hosted Sepia, so what it writes and prints is part of the
// product. These tests run the real script in a throwaway folder with stand-ins for docker, curl and uv on the PATH:
// nothing is built or started, and the stand-ins record how they were called. The full path, with real containers,
// is scripts/smoke-self.sh.

import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ROOT } from './env-scan.ts'

const VERSION = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version

const STUBS: Record<string, string> = {
  // Answers the questions dev.sh asks Docker, and records every call with the settings compose would see.
  docker: `#!/bin/sh
echo "docker $* | MODE=\${MODE-unset} BLOCK_PRIVATE=\${BROWSER_BLOCK_PRIVATE-unset} BROWSER_URL=\${COMPOSE_BROWSER_URL-unset}" >> "$STUB_LOG"
case "$*" in
  "compose version --short") echo 2.30.0 ;;
  "network inspect"*) echo 127.0.0.1 ;;
  # Which folders the containers of the project came from, and whether its database volume exists.
  "ps --all --filter label=com.docker.compose.project="*) [ -z "\${STUB_PROJECT_DIRS:-}" ] || printf '%s\\n' "$STUB_PROJECT_DIRS" ;;
  "volume ls --quiet --filter name=^"*) [ -z "\${STUB_VOLUME:-}" ] || echo "$STUB_VOLUME" ;;
esac
exit 0
`,
  // Every health check answers: the API, and whatever listens on the own-browser port.
  curl: `#!/bin/sh
echo '{"ok":true,"mode":"self","db":true,"mail":{"ok":true,"checkedAt":1,"problems":[]}}'
`,
  // "uv run uvicorn app.main:app ..." stays up like the real service; STUB_UV_EXITS makes it die at once, as it
  // does when its port is taken.
  uv: `#!/bin/sh
[ "$1" = run ] || exit 0
# "uv run python -c ... find_own_browser": is there a browser this service can drive?
[ "$2" != python ] || { [ -z "\${STUB_NO_BROWSER:-}" ]; exit; }
echo "uv $* | MODE=\${MODE-unset} BLOCK_PRIVATE=\${BROWSER_BLOCK_PRIVATE-unset} PROFILE=\${BROWSER_OWN_PROFILE_DIR-unset}" >> "$STUB_LOG"
[ -z "\${STUB_UV_EXITS:-}" ] || exit 1
trap 'kill "$child" 2>/dev/null; exit 0' TERM INT
sleep 60 &
child=$!
wait "$child"
`,
}

const MAILBOX = ['SELF_MAILBOX=me@example.org', 'SMTP_HOST=smtp.example.org', 'SMTP_USER=me@example.org', 'SMTP_PASS=x', 'IMAP_HOST=imap.example.org', 'IMAP_USER=me@example.org', 'IMAP_PASS=x', 'OPENROUTER_API_KEY=sk-or-test']

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
/** True once the process is gone. A killed child of this test process still counts as there until Node has noticed. */
async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 40 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50))
  return !alive(pid)
}

describe('scripts/dev.sh', () => {
  const dirs: string[] = []
  const strays: number[] = []

  function sandbox() {
    const dir = mkdtempSync(join(tmpdir(), 'sepia-dev-sh-'))
    dirs.push(dir)
    for (const d of ['scripts', 'bin', 'services/browser']) mkdirSync(join(dir, d), { recursive: true })
    for (const f of ['scripts/dev.sh', '.env.example', 'package.json']) copyFileSync(join(ROOT, f), join(dir, f))
    writeFileSync(join(dir, 'services/browser/Dockerfile'), '')
    for (const [name, body] of Object.entries(STUBS)) {
      writeFileSync(join(dir, 'bin', name), body)
      chmodSync(join(dir, 'bin', name), 0o755)
    }
    const log = join(dir, 'stub.log')
    const run = (args: string[], extra: Record<string, string> = {}) => {
      // A clean environment: the developer's own MODE, ports or keys must not leak into the run.
      const res = spawnSync('bash', ['scripts/dev.sh', ...args], { cwd: dir, encoding: 'utf8', timeout: 60_000, env: { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, HOME: process.env.HOME ?? dir, STUB_LOG: log, ...extra } })
      return { code: res.status, out: `${res.stdout}${res.stderr}` }
    }
    const env = () => readFileSync(join(dir, '.env'), 'utf8')
    const value = (key: string) => env().split('\n').find((l) => l.startsWith(`${key}=`))?.slice(key.length + 1)
    const fillIn = (lines: string[]) => {
      const keys = new Set(lines.map((l) => l.split('=')[0]))
      writeFileSync(join(dir, '.env'), [...env().split('\n').filter((l) => !keys.has(l.split('=')[0])), ...lines].join('\n') + '\n')
    }
    const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [])
    const pidFile = join(dir, '.data/own-browser.pid')
    return { dir, run, env, value, fillIn, calls, pidFile }
  }
  /**
   * A running program of ours that has nothing to do with Sepia. `argv` is extra text on its command line. Started
   * through a shell that exits, so it is nobody's child, like a service left running after a reboot.
   */
  function bystander(...argv: string[]): number {
    const quoted = [process.execPath, '-e', 'setInterval(() => {}, 1000)', ...argv].map((a) => `'${a}'`).join(' ')
    const pid = Number(spawnSync('sh', ['-c', `${quoted} >/dev/null 2>&1 & echo $!`], { encoding: 'utf8' }).stdout)
    expect(pid).toBeGreaterThan(1)
    strays.push(pid)
    return pid
  }

  afterEach(() => {
    for (const pid of strays.splice(0)) if (alive(pid)) process.kill(pid, 'SIGKILL')
    for (const dir of dirs.splice(0)) {
      const pid = Number(existsSync(join(dir, '.data/own-browser.pid')) ? readFileSync(join(dir, '.data/own-browser.pid'), 'utf8') : 0)
      if (pid && alive(pid)) process.kill(pid)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('first --self run: writes a self-mode .env that only the owner can read, and stops at the missing settings', () => {
    const s = sandbox()
    const first = s.run(['--self'])

    expect(first.code).not.toBe(0)
    expect(first.out).toMatch(/self mode needs these in \.env: .*SMTP_HOST.*IMAP_PASS.*SELF_MAILBOX.*OPENROUTER_API_KEY \(or MODEL_BASE_URL for a local model\)/)
    expect(s.calls().some((c) => c.startsWith('docker compose up'))).toBe(false)

    expect(s.value('MODE')).toBe('self')
    expect(s.value('COMPOSE_PROFILES')).toBe('self')
    expect(s.value('MAIL_DRIVER')).toBe('smtp')
    // People-search opt-outs are submitted once the person confirms a listing. The code default, dry_run, submits
    // nothing at all, so a self-hosted Sepia left on it would never remove a people-search listing.
    expect(s.value('PEOPLE_SEARCH_MODE')).toBe('approve')
    expect(s.value('SELF_API_TOKEN')).toMatch(/^[0-9a-f]{64}$/)
    expect(s.value('BETTER_AUTH_SECRET')).toMatch(/^[0-9a-f]{64}$/)
    expect(s.value('ENCRYPTION_KEY')!.length).toBeGreaterThanOrEqual(43)
    expect(statSync(join(s.dir, '.env')).mode & 0o777).toBe(0o600)
  })

  it('a first run without --self stays a dev install: nothing is submitted to people-search sites', () => {
    const s = sandbox()
    const res = s.run([])
    expect(res.code).toBe(0)
    expect(s.value('MODE')).toBe('dev')
    expect(s.value('PEOPLE_SEARCH_MODE')).toBe('dry_run')
    expect(res.out).toContain(`Starting Sepia ${VERSION} (mode: dev, profiles: dev)`)
  })

  it('with a mailbox filled in: starts the self profile, prints the version and the mailbox status', () => {
    const s = sandbox()
    s.run(['--self'])
    s.fillIn(MAILBOX)
    const res = s.run(['--self'])

    expect(res.code).toBe(0)
    expect(res.out).toContain(`Starting Sepia ${VERSION} (mode: self, profiles: self)`)
    expect(res.out).toMatch(/Mailbox +working/)
    // An .env that already exists is never rewritten: the person's own choice of mode stays.
    s.fillIn(['PEOPLE_SEARCH_MODE=dry_run'])
    s.run(['--self'])
    expect(s.value('PEOPLE_SEARCH_MODE')).toBe('dry_run')

    // Compose gets MODE=self and no BROWSER_BLOCK_PRIVATE of its own: the browser service decides that by MODE, so
    // a later plain `docker compose up -d` behaves the same as this script.
    const up = s.calls().find((c) => c.startsWith('docker compose up'))!
    expect(up).toContain('docker compose up --build --detach')
    expect(up).toContain('MODE=self')
    expect(up).toContain('BLOCK_PRIVATE=unset')
  })

  it('after an update: names the settings .env.example has that .env lacks', () => {
    const s = sandbox()
    s.run(['--self'])
    s.fillIn(MAILBOX)
    expect(s.run(['--self']).out).not.toContain('.env.example has settings your .env does not')

    writeFileSync(join(s.dir, '.env'), s.env().split('\n').filter((l) => !/^(PEOPLE_SEARCH_MODE|WEB_PORT)=/.test(l)).join('\n'))
    const res = s.run(['--self'])
    expect(res.code).toBe(0)
    expect(res.out).toMatch(/\.env\.example has settings your \.env does not: .*WEB_PORT/)
    expect(res.out).toMatch(/does not: .*PEOPLE_SEARCH_MODE/)
  })

  describe('--audit', () => {
    // Linux asks for a screen before it shows a browser window; CI has none.
    const screen = { DISPLAY: ':0' }

    it('starts on the first run, with no mailbox and no model, reading sites with the browser of this computer', () => {
      const s = sandbox()
      const res = s.run(['--audit'], screen)
      expect(res.code, res.out).toBe(0)
      expect(res.out).toContain('Sepia is running, as an audit only')
      expect(res.out).toContain('http://localhost:8081')
      expect(res.out).toContain('Nothing is sent or submitted to anyone')
      expect(res.out).not.toContain('Mailbox')
      // The API reads the setting from .env, so it holds for every later start too. The rest is a self install.
      expect(s.value('AUDIT_ONLY')).toBe('1')
      expect([s.value('MODE'), s.value('PEOPLE_SEARCH_MODE'), s.value('SMTP_HOST'), s.value('OPENROUTER_API_KEY')]).toEqual(['self', 'approve', '', ''])
      expect(s.value('SELF_API_TOKEN')).toMatch(/^[0-9a-f]{64}$/)
      const up = s.calls().find((c) => c.startsWith('docker compose up'))!
      expect(up).toContain('BROWSER_URL=http://host.docker.internal:8791')
      expect(up).toContain('--no-deps postgres api web') // the browser image, by far the largest, is not built
      s.run(['--down'])
    })

    it.each([
      ['no supported browser', { STUB_NO_BROWSER: '1' }, /No supported browser was found on this computer\. Install Google Chrome/],
      ['the person asks for it', {}, null],
    ])('falls back to the browser inside Docker: %s', (_, extra, why) => {
      const s = sandbox()
      const res = s.run(why ? ['--audit'] : ['--audit', '--docker-browser'], { ...screen, ...extra })
      expect(res.code, res.out).toBe(0)
      if (why) {
        expect(res.out).toMatch(why)
        expect(res.out).toContain('Most of them turn that one away')
      } else expect(res.out).not.toContain('note:')
      expect(s.calls().some((c) => c.startsWith('uv run uvicorn'))).toBe(false)
      const up = s.calls().find((c) => c.startsWith('docker compose up'))!
      expect(up).toContain('BROWSER_URL=unset')
      expect(up).not.toContain('--no-deps')
    })

    it('says what is missing when uv is not installed, and starts all the same', () => {
      const s = sandbox()
      rmSync(join(s.dir, 'bin/uv'))
      // Only the tools the script needs, so a uv installed on this computer is not found.
      const tools = join(s.dir, 'tools')
      mkdirSync(tools)
      for (const t of ['bash', 'sh', 'awk', 'sed', 'grep', 'cat', 'cp', 'rm', 'mv', 'mktemp', 'chmod', 'mkdir', 'openssl', 'tr', 'cut', 'tail', 'head', 'sort', 'comm', 'seq', 'sleep', 'uname', 'dirname', 'ps', 'git', 'nohup']) {
        const at = spawnSync('sh', ['-c', `command -v ${t}`], { encoding: 'utf8' }).stdout.trim()
        if (at.startsWith('/')) symlinkSync(at, join(tools, t))
      }
      const res = s.run(['--audit'], { ...screen, PATH: `${join(s.dir, 'bin')}:${tools}` })
      expect(res.code, res.out).toBe(0)
      expect(res.out).toContain('uv is not installed. Install it (https://docs.astral.sh/uv/), then run this again.')
    })

    it('becomes the full install with --self once the settings are there, and not before', () => {
      const s = sandbox()
      s.run(['--audit', '--docker-browser'])
      const key = s.value('ENCRYPTION_KEY')
      const early = s.run(['--self'])
      expect(early.code).not.toBe(0)
      expect(early.out).toContain('scripts/dev.sh --audit needs none of them')
      expect(s.value('AUDIT_ONLY')).toBe('1') // a restart of the audit stays an audit

      s.fillIn(MAILBOX)
      const full = s.run(['--self'])
      expect(full.code, full.out).toBe(0)
      expect(full.out).toContain('Removal is on from now')
      expect([s.value('AUDIT_ONLY'), s.value('ENCRYPTION_KEY')]).toEqual(['', key])

      // And back: the person is told that their letters stop.
      const back = s.run(['--audit', '--docker-browser'])
      expect(back.out).toContain('Letters, replies and forms stop until you run scripts/dev.sh --self again')
      expect(s.value('AUDIT_ONLY')).toBe('1')
    })

    it('names the command that keeps the browser of the audit, and says when opt-outs go', () => {
      const s = sandbox()
      const own = s.run(['--audit'], screen).out
      expect(own).toMatch(/then:\n +scripts\/dev\.sh --self --own-browser\n/)
      expect(own).toContain('get their opt-out once you approve in the app')
      expect(s.run(['--audit', '--docker-browser']).out).toMatch(/then:\n +scripts\/dev\.sh --self\n/)
    })

    it('a later start without --own-browser stops the browser service of the audit', async () => {
      const s = sandbox()
      s.run(['--audit'], screen)
      const service = Number(readFileSync(s.pidFile, 'utf8'))
      expect(alive(service)).toBe(true)
      s.fillIn(MAILBOX)
      const full = s.run(['--self'])
      expect(full.code, full.out).toBe(0)
      expect(existsSync(s.pidFile)).toBe(false)
      expect(await gone(service)).toBe(true)
    })

    it.each(['0', 'off', 'False', 'no'])('AUDIT_ONLY=%s is off, as the API reads it', (off) => {
      const s = sandbox()
      expect(s.run([]).code).toBe(0)
      s.fillIn([`AUDIT_ONLY=${off}`])
      expect(s.run([]).code).toBe(0)
      s.fillIn(MAILBOX)
      const full = s.run(['--self'])
      expect(full.code, full.out).toBe(0)
      expect(full.out).not.toContain('was an audit only')
    })

    it('refuses flags that contradict it, and a dev start of an audit install', () => {
      const s = sandbox()
      expect(s.run(['--audit', '--self']).code).toBe(2)
      expect(s.run(['--self', '--docker-browser']).code).toBe(2)
      expect(existsSync(join(s.dir, '.env'))).toBe(false)
      s.run(['--audit', '--docker-browser'])
      const dev = s.run([])
      expect(dev.code).not.toBe(0)
      expect(dev.out).toContain('This install is an audit only')
    })
  })

  describe('one install per person', () => {
    it('the addresses in .env follow the ports, and an address the person chose stays', () => {
      const s = sandbox()
      s.run(['--self'])
      expect([s.value('PUBLIC_URL'), s.value('EXPO_PUBLIC_API_URL'), s.value('APP_URL')]).toEqual(['http://localhost:8787', 'http://localhost:8787', 'http://localhost:8081'])

      s.fillIn([...MAILBOX, 'API_PORT=8887', 'WEB_PORT=8181'])
      expect(s.run(['--self']).out).toContain('Web app      http://localhost:8181')
      expect([s.value('PUBLIC_URL'), s.value('EXPO_PUBLIC_API_URL'), s.value('APP_URL')]).toEqual(['http://localhost:8887', 'http://localhost:8887', 'http://localhost:8181'])

      // Moved again, now from an address that is not the default.
      s.fillIn(['API_PORT=8987', 'PUBLIC_URL=http://sepia.localhost:9000'])
      s.run(['--self'])
      expect([s.value('PUBLIC_URL'), s.value('EXPO_PUBLIC_API_URL'), s.value('APP_URL')]).toEqual(['http://sepia.localhost:9000', 'http://localhost:8987', 'http://localhost:8181'])
    })

    it('keeps the name and ports given on the first run', () => {
      const s = sandbox()
      s.run(['--self'], { COMPOSE_PROJECT_NAME: 'sepia-sam', API_PORT: '8887', WEB_PORT: '8181', POSTGRES_PORT: '5532', BROWSER_PORT: '8890', OWN_BROWSER_PORT: '8891' })
      expect(['COMPOSE_PROJECT_NAME', 'API_PORT', 'WEB_PORT', 'POSTGRES_PORT', 'BROWSER_PORT', 'OWN_BROWSER_PORT'].map(s.value)).toEqual(['sepia-sam', '8887', '8181', '5532', '8890', '8891'])
      expect(s.value('PUBLIC_URL')).toBe('http://localhost:8887')
    })

    it('neither starts over nor stops the install of another person that has the same name', () => {
      const s = sandbox()
      s.run(['--self'])
      s.fillIn(MAILBOX)
      const first = mkdtempSync(join(tmpdir(), 'sepia-first-install-'))
      dirs.push(first)
      const taken = { STUB_PROJECT_DIRS: first }

      const up = s.run(['--self'], taken)
      expect(up.code).not.toBe(0)
      expect(up.out).toContain(`The Docker project 'sepia' belongs to the copy of Sepia in ${first}`)
      expect(up.out).toContain('docs/self-host.md')
      const down = s.run(['--down'], taken)
      expect(down.code).not.toBe(0)
      expect(down.out).toContain('Nothing was stopped')
      expect(s.calls().some((c) => /^docker compose .*(up|down)\b/.test(c))).toBe(false)

      // Its own containers, and those of a folder that was since renamed, are no obstacle.
      expect(s.run(['--self'], { STUB_PROJECT_DIRS: `${s.dir}\n${join(first, 'gone')}` }).code).toBe(0)
      expect(s.run(['--down'], { STUB_PROJECT_DIRS: s.dir }).code).toBe(0)
    })

    it('does not write a new key next to a database that already exists', () => {
      const s = sandbox()
      const res = s.run(['--self'], { STUB_VOLUME: 'sepia_pgdata' })
      expect(res.code).not.toBe(0)
      expect(res.out).toContain("already holds a Sepia database under the project name 'sepia'")
      expect(existsSync(join(s.dir, '.env'))).toBe(false)

      // Once there is an .env, the volume is this install's own.
      s.run(['--self'])
      s.fillIn(MAILBOX)
      expect(s.run(['--self'], { STUB_VOLUME: 'sepia_pgdata' }).code).toBe(0)
    })

    it('does not open the database of the install its folder was copied from, also when that one is stopped', () => {
      const first = sandbox()
      first.run(['--self'])
      first.fillIn(MAILBOX)
      expect(first.run(['--self']).code).toBe(0)
      const copy = sandbox()
      copyFileSync(join(first.dir, '.env'), join(copy.dir, '.env'))

      // No container of the first install is left for Docker to name.
      const res = copy.run(['--self'])
      expect(res.code).not.toBe(0)
      expect(res.out).toContain(`This folder is a copy of the install in ${realpathSync(first.dir)}`)
      expect(res.out).toContain('docs/self-host.md')
      expect(copy.calls().some((c) => c.startsWith('docker compose up'))).toBe(false)
      expect(first.run(['--self']).code).toBe(0)

      // With a name of its own it is an install of its own.
      copy.fillIn(['COMPOSE_PROJECT_NAME=sepia-sam'])
      expect(copy.run(['--self']).code).toBe(0)
      expect(copy.value('SEPIA_INSTALL_DIR')).toBe(realpathSync(copy.dir))

      // A folder that was moved is still the same install.
      const moved = sandbox()
      copyFileSync(join(first.dir, '.env'), join(moved.dir, '.env'))
      rmSync(first.dir, { recursive: true })
      expect(moved.run(['--self']).code).toBe(0)
      expect(moved.value('SEPIA_INSTALL_DIR')).toBe(realpathSync(moved.dir))
    })

    it('gives a second install a browser profile of its own', () => {
      const s = sandbox()
      s.run(['--self'], { COMPOSE_PROJECT_NAME: 'sepia-sam' })
      s.fillIn(MAILBOX)
      expect(s.run(['--self', '--own-browser']).code).toBe(0)
      expect(s.calls().find((c) => c.startsWith('uv run uvicorn'))).toContain(`PROFILE=${process.env.HOME}/.sepia/browser-profile-sepia-sam`)
      s.run(['--down'])

      const first = sandbox()
      first.run(['--self'])
      first.fillIn(MAILBOX)
      expect(first.run(['--self', '--own-browser']).code).toBe(0)
      expect(first.calls().find((c) => c.startsWith('uv run uvicorn'))).toMatch(/PROFILE=$/)
    })
  })

  describe('--own-browser and the pid file', () => {
    it('--down stops the browser service it started, and nothing else', async () => {
      const s = sandbox()
      mkdirSync(join(s.dir, '.data'))
      // After a reboot the number in the pid file can belong to any program.
      const other = bystander()
      writeFileSync(s.pidFile, `${other}\n`)
      expect(s.run(['--down']).code).toBe(0)
      expect(alive(other)).toBe(true)
      expect(existsSync(s.pidFile)).toBe(false)

      const service = bystander('uvicorn app.main:app', '--port', '8791')
      writeFileSync(s.pidFile, `${service}\n`)
      expect(s.run(['--down']).code).toBe(0)
      expect(await gone(service)).toBe(true)

      writeFileSync(s.pidFile, 'not a number\n')
      expect(s.run(['--down']).code).toBe(0)
    })

    it('a stale pid file is not taken for a running service: the service is started, and the other program is left alone', async () => {
      const s = sandbox()
      s.run(['--self'])
      s.fillIn(MAILBOX)
      mkdirSync(join(s.dir, '.data'))
      const other = bystander()
      writeFileSync(s.pidFile, `${other}\n`)

      const res = s.run(['--self', '--own-browser'])
      expect(res.code).toBe(0)
      expect(res.out).not.toContain('already running')
      expect(res.out).toContain('Starting the browser service on this computer (127.0.0.1:8791)')
      const started = Number(readFileSync(s.pidFile, 'utf8'))
      expect(started).not.toBe(other)
      expect(alive(started)).toBe(true)
      expect(alive(other)).toBe(true)
      // The service refuses private addresses by MODE, and the API container is pointed at it.
      expect(s.calls().find((c) => c.startsWith('uv run uvicorn app.main:app'))).toContain('MODE=self BLOCK_PRIVATE=')
      expect(s.calls().find((c) => c.startsWith('docker compose up'))).toContain('BROWSER_URL=http://host.docker.internal:8791')

      // Running it again starts a fresh one, so changed settings in .env take effect.
      expect(s.run(['--self', '--own-browser']).code).toBe(0)
      const again = Number(readFileSync(s.pidFile, 'utf8'))
      expect(again).not.toBe(started)
      expect(await gone(started)).toBe(true)
      expect(alive(again)).toBe(true)

      expect(s.run(['--down']).code).toBe(0)
      expect(await gone(again)).toBe(true)
      expect(alive(other)).toBe(true)
    })

    it('says so when the service exits at once, even if something else answers on its port', () => {
      const s = sandbox()
      s.run(['--self'])
      s.fillIn(MAILBOX)
      const res = s.run(['--self', '--own-browser'], { STUB_UV_EXITS: '1' })
      expect(res.code).not.toBe(0)
      expect(res.out).toContain('The browser service did not start')
      expect(existsSync(s.pidFile)).toBe(false)
      expect(s.calls().some((c) => c.startsWith('docker compose up'))).toBe(false)
    })
  })
})
