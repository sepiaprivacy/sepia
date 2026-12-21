# Deploying

Production is one Lightsail instance running `docker-compose.prod.yml`: Caddy (HTTPS, web app), api, browser,
postgres and a backup container. The api and browser images are the same ones you run locally. Every push to `main`
builds the images, pushes them to GHCR and restarts the server.

```
 push to main ──▶ GitHub Actions ──build──▶ ghcr.io/<owner>/<repo>-{api,browser,web,backup}:<sha>
                         │
                         └─ssh──▶ Lightsail /opt/sepia/deploy.sh <sha> ──▶ docker compose pull && up -d
```

## First deploy

1. **AWS and DNS:** [aws-setup.md](aws-setup.md) steps 1–3. `tofu output server_ip` is the server.
2. **Server bootstrap.** OpenTofu ran `deploy/bootstrap.sh` on first boot. Check, or run it by hand on a server you
   created yourself:
   ```sh
   ssh -i ~/.ssh/sepia ubuntu@<ip> 'docker --version && swapon --show && sudo ufw status'
   # by hand: scp deploy/bootstrap.sh ubuntu@<ip>: && ssh ubuntu@<ip> sudo bash bootstrap.sh
   ```
3. **Secrets on the server.** Start from `deploy/production.env.example`, paste in
   `tofu -chdir=infra/tofu output -raw env_file`, and fill the rest:
   ```sh
   openssl rand -hex 24      # POSTGRES_PASSWORD
   openssl rand -hex 32      # BETTER_AUTH_SECRET
   openssl rand -base64 32   # ENCRYPTION_KEY — also store it in your password manager
   scp production.env ubuntu@<ip>:/opt/sepia/.env
   ssh ubuntu@<ip> chmod 600 /opt/sepia/.env
   ```
   Staging first: set `MAIL_REDIRECT_TO=you@yourmail` so no letter reaches a broker.
4. **GitHub settings** (repository → Settings → Secrets and variables → Actions):

   | Kind | Name | Value |
   |---|---|---|
   | Variable | `API_HOST` | `api.example.com` (baked into the web build as `EXPO_PUBLIC_API_URL`) |
   | Variable | `DEPLOY_ENABLED` | `true` (until set, the workflow only builds and pushes images) |
   | Variable | `DEPLOY_USER` | optional, default `ubuntu` |
   | Secret | `LIGHTSAIL_HOST` | the static IP |
   | Secret | `LIGHTSAIL_SSH_KEY` | private key matching `ssh_public_key` (contents of `~/.ssh/sepia`) |
   | Secret | `LIGHTSAIL_KNOWN_HOSTS` | optional, recommended: output of `ssh-keyscan -t ed25519 <ip>` |

   The workflow uses the built-in `GITHUB_TOKEN` to push to GHCR and to pull on the server for the length of the
   deploy; no registry secret is needed. Create a GitHub environment named `production` if you want manual approval
   before each deploy.
5. **Push to `main`** (or run the workflow by hand: Actions → deploy → Run workflow). Caddy gets the certificates on
   the first request; `https://api.<domain>/api/health` should answer within a minute.
6. **SNS subscription:** [aws-setup.md](aws-setup.md) step 5.

## Everyday operations

All on the server, in `/opt/sepia`:

```sh
alias dc='docker compose --env-file .env --env-file release.env -f docker-compose.prod.yml'
dc ps                              # status and health
dc logs -f --tail 100 api          # logs (rotated: 10 MB × 5 per container)
./deploy.sh                        # re-deploy the current release (e.g. after editing .env)
./deploy.sh <older-commit-sha>     # roll back
dc exec postgres psql -U sepia # database shell
docker stats --no-stream           # memory per container
```

`./deploy.sh` pulls from GHCR. Packages are private by default: either make them public (GitHub → Packages →
package settings) or `docker login ghcr.io` on the server with a personal access token that has `read:packages`
before running it by hand.

Images are tagged with the commit SHA and `latest`; `release.env` on the server records which SHA is running.

## Backups

The `backup` container runs `pg_dump` every night at 03:17 UTC (`BACKUP_SCHEDULE`) and streams it to
`s3://<files bucket>/backups/sepia-<timestamp>.dump` (SSE-S3 encrypted; also AES-256 client-side when
`BACKUP_PASSPHRASE` is set). S3 deletes backups after 30 days.

This is the promise behind account deletion (docs/ARCHITECTURE.md 6d): deleted accounts are removed from the live
database and files at once, and leave the backups when they expire, so within 30 days. Do not raise
`backup_retention_days` without changing that promise (the API reports `BACKUP_RETENTION_DAYS`, default 30, to the
app). If you restore a backup, deletions made after its timestamp are undone: re-run them.

```sh
dc run --rm backup now                        # back up right now
dc logs backup                                # last runs
aws s3 ls s3://<files bucket>/backups/        # from your laptop (admin credentials)
```

Keep `ENCRYPTION_KEY` (and `BACKUP_PASSPHRASE`) outside the server too: the PII columns in a dump cannot be read
without it.

### Restore a backup

```sh
# on your laptop, with admin AWS credentials
aws s3 cp s3://<files bucket>/backups/sepia-20261221T031700Z.dump .
# only if it ends in .enc:
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in sepia-….dump.enc -out sepia.dump
scp sepia.dump ubuntu@<ip>:/tmp/

# on the server
dc stop api
dc exec -T postgres pg_restore -U sepia -d sepia --clean --if-exists --no-owner < /tmp/sepia.dump
dc start api
rm /tmp/sepia.dump
```

Test a restore once a quarter: run the stack locally (`scripts/dev.sh`), and restore into the local Postgres with
the same `pg_restore` line using `docker compose exec -T postgres`.

## Resource limits

The instance has 2 GB RAM plus a 2 GB swap file. Limits in `docker-compose.prod.yml`:

| Container | Memory limit | CPU | OOM priority |
|---|---|---|---|
| postgres | 448 MB | 1.0 | protected (`oom_score_adj -800`) |
| api | 512 MB | 1.0 | normal |
| browser (Chromium) | 896 MB, 512 processes | 1.25 | killed first (`oom_score_adj 800`) |
| caddy | 128 MB | 0.5 | normal |
| backup | 128 MB | 0.5 | normal |

If Chromium runs out of memory, only the browser container restarts and the form run is reported as failed; the
API and Postgres keep running. When `docker stats` shows the browser at its limit often, it is time for a second
instance (see [costs.md](costs.md#scaling)).

## Security notes

- Only 22, 80 and 443 are open (Lightsail firewall and `ufw`). Postgres, the API port and the browser service are
  reachable only inside the Docker network.
- SSH: keys only, root login off, fail2ban on. To restrict SSH to your IP, set `ssh_allowed_cidrs` in OpenTofu —
  but GitHub-hosted runners deploy over SSH from changing addresses, so you would need a self-hosted runner or the
  published GitHub IP ranges.
- The browser container gets only `OPENROUTER_API_KEY` and `BROWSER_MODEL`, never database, mail or AWS secrets:
  it visits untrusted websites.
- Ubuntu installs security updates daily and reboots at 04:30 UTC when a kernel update requires it; containers come
  back with `restart: unless-stopped`.
