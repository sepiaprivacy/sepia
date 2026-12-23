// The local stack's safety rules, checked against docker-compose.yml itself. A YAML library is not needed: the file
// is ours and each service is one indented block.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ROOT } from './env-scan.ts'

const compose = readFileSync(join(ROOT, 'docker-compose.yml'), 'utf8')

/** The text of one service's block ("  name:" up to the next service or top-level key). */
function service(name: string): string {
  const start = compose.indexOf(`\n  ${name}:\n`)
  if (start < 0) throw new Error(`no service ${name}`)
  const rest = compose.slice(start + 1)
  const end = rest.slice(1).search(/\n {0,2}[a-z_-]+:\n/)
  return end < 0 ? rest : rest.slice(0, end + 1)
}

describe('docker-compose.yml (the local and self-host stack)', () => {
  it('finds the services', () => {
    for (const name of ['postgres', 'api', 'browser', 'web']) expect(service(name)).toContain(`${name}:`)
    expect(service('browser')).not.toContain('Dockerfile.api')
  })

  it('the browser container never gets the whole .env: it opens untrusted sites', () => {
    const browser = service('browser')
    expect(browser).not.toMatch(/^\s*env_file:/m)
    // None of the secrets a self-hoster's .env holds may be passed to it by name either.
    for (const secret of ['SMTP_PASS', 'IMAP_PASS', 'ENCRYPTION_KEY', 'BETTER_AUTH_SECRET', 'SELF_API_TOKEN', 'POSTGRES_PASSWORD', 'DATABASE_URL', 'AWS_SECRET_ACCESS_KEY', 'POSTMARK_SERVER_TOKEN', 'REVENUECAT_SECRET_KEY']) {
      expect(browser, secret).not.toContain(secret)
    }
  })

  it('leaves refusing private addresses to the browser service, which decides by MODE', () => {
    // A default written here would win over the service's own rule (on in self mode). It once said "false", and
    // only scripts/dev.sh turned it on, so a plain `docker compose up -d` of a self-host install turned it off.
    const browser = service('browser')
    expect(browser).toMatch(/^\s*BROWSER_BLOCK_PRIVATE: \$\{BROWSER_BLOCK_PRIVATE:-\}$/m)
    expect(browser).toMatch(/^\s*MODE: \$\{MODE:-dev\}$/m)
    expect(readFileSync(join(ROOT, 'scripts/dev.sh'), 'utf8')).not.toMatch(/export BROWSER_BLOCK_PRIVATE/)
  })

  it('names the images after the install, so a second install never replaces the web app of the first', () => {
    // The web image holds one install's API address and local token. With one name for all installs, building the
    // second person's would change what the first person's next `docker compose up -d` starts.
    for (const name of ['api', 'browser', 'web']) expect(service(name)).toContain(`image: \${COMPOSE_PROJECT_NAME:-sepia}-${name}:local`)
    expect(compose).not.toMatch(/^\s*container_name:/m)
  })

  it('keeps backups made in the project folder out of git and out of the images', () => {
    // docs/self-host.md writes them there. They hold personal data.
    for (const file of ['.gitignore', 'Dockerfile.api.dockerignore', 'deploy/Dockerfile.web.dockerignore']) {
      const lines = readFileSync(join(ROOT, file), 'utf8').split('\n').map((l) => l.replace(/\/$/, ''))
      for (const pattern of ['*.dump', 'sepia-files-*.tar', '.data']) expect(lines, `${file}: ${pattern}`).toContain(pattern)
    }
    const guide = readFileSync(join(ROOT, 'docs/self-host.md'), 'utf8')
    expect(guide).toContain('> sepia-$(date +%F).dump')
    expect(guide).toContain('> sepia-files-$(date +%F).tar')
  })

  it('the self-host guide only names commands that work without Node: everything runs in the containers', () => {
    const guide = readFileSync(join(ROOT, 'docs/self-host.md'), 'utf8')
    const bare = guide.split('\n').filter((l) => /pnpm --filter/.test(l.replace(/docker compose exec api pnpm --filter/g, '')))
    expect(bare).toEqual([])
  })

  it('publishes every port on this computer only', () => {
    const ports = [...compose.matchAll(/^\s*- "([^"]+)"/gm)].map((m) => m[1]!).filter((p) => /:\d+$/.test(p))
    expect(ports.length).toBeGreaterThanOrEqual(5)
    for (const p of ports) expect(p, p).toMatch(/^(127\.0\.0\.1|\$\{API_BIND:-127\.0\.0\.1\}):/)
  })

  it('the API container listens where Docker can reach it, and the web app is built with the local token', () => {
    expect(service('api')).toMatch(/^\s*HOST: 0\.0\.0\.0$/m)
    expect(service('web')).toContain('EXPO_PUBLIC_SELF_TOKEN: ${SELF_API_TOKEN:-}')
    expect(service('web')).toMatch(/^\s*target: local/m)
  })
})
