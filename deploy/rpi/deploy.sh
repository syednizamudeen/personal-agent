#!/usr/bin/env bash
# Deploys personal-agent on the Raspberry Pi. The GitHub Actions runner on the Pi runs it
# after the tests pass (.github/workflows/ci-cd.yml):
#
#   bash deploy/rpi/deploy.sh "$GITHUB_WORKSPACE"
#
# Settings come from the GitHub Environment "production" as environment variables, and
# are written to the deploy dir's .env on every deploy (later manual `docker compose`
# commands on the Pi need it).
#
# The repo is public, and so are its Actions logs. This script therefore never prints
# .env, `docker compose config` (both hold secrets), the deploy path (it contains the
# Pi's username) or the app's logs (they contain contacts' numbers and messages).
set -euo pipefail

SRC="${1:?usage: deploy.sh <source-dir>}"
DEPLOY_DIR="${DEPLOY_DIR:-$HOME/personal-agent}"

mkdir -p "$DEPLOY_DIR"

# 1. Sync the code. Excluded paths are also protected from --delete, so the Pi's .env
#    and override survive. .env.example is kept so a first deploy has it to copy from.
rsync -a --delete \
  --exclude .git \
  --include /.env.example --exclude '/.env*' \
  --exclude /docker-compose.override.yml \
  --exclude node_modules --exclude /web/node_modules --exclude /web/dist \
  "$SRC"/ "$DEPLOY_DIR"/

# 2. The Pi's port, memory and CPU settings.
cp "$DEPLOY_DIR/deploy/rpi/docker-compose.override.yml" "$DEPLOY_DIR/docker-compose.override.yml"

cd "$DEPLOY_DIR"

# 3. Write .env. Values are single-quoted (Compose reads them literally); one that
#    contains a quote or a line break can't be, and is refused by name, never printed.
#    Unset optional settings are left out so docker-compose.yml's defaults apply.
REQUIRED_KEYS=(POSTGRES_PASSWORD REDIS_PASSWORD SESSION_SECRET APP_BASE_URL)
OPTIONAL_KEYS=(OLLAMA_MODEL MESSAGE_WORKER_CONCURRENCY OLLAMA_TIMEOUT_MS WEB_PORT APP_PORT
  SESSION_COOKIE_SECURE SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASS EMAIL_FROM TS_AUTHKEY)
for key in "${REQUIRED_KEYS[@]}"; do
  if [ -z "${!key:-}" ]; then
    echo "error: $key is not set. Add it to the GitHub Environment \"production\"." >&2
    exit 1
  fi
done
env_lines=()
for key in "${REQUIRED_KEYS[@]}" "${OPTIONAL_KEYS[@]}"; do
  value="${!key:-}"
  [ -n "$value" ] || continue
  if [[ "$value" == *"'"* || "$value" == *$'\n'* ]]; then
    echo "error: $key contains a quote or a line break, which .env can't hold safely." >&2
    exit 1
  fi
  env_lines+=("$key='$value'")
done
(umask 077 && printf '%s\n' "${env_lines[@]}" > .env.tmp)
mv .env.tmp .env

# The override uses `!override`, which older Compose versions can't parse.
compose_version=$(docker compose version --short | sed 's/^v//')
if [ "$(printf '%s\n' 2.24.4 "$compose_version" | sort -V | head -n 1)" != 2.24.4 ]; then
  echo "error: Docker Compose $compose_version is too old; 2.24.4 or later is needed." >&2
  exit 1
fi

# 4. Build first: if the build fails, the running containers are left untouched.
#    --pull refreshes the base images, so they pick up OS security fixes.
docker compose build --pull

# 5. Migrations need the database up; --wait blocks until its healthcheck passes.
docker compose up -d --wait postgres redis
docker compose run --rm --no-deps app npx prisma migrate deploy

# 6. Start everything. The first deploy also downloads the AI model (~3 GB), which
#    the app waits for.
docker compose up -d --remove-orphans

# 7. Wait for the app to answer.
app_port="${APP_PORT:-3000}"
[[ "$app_port" =~ ^[0-9]+$ ]] || app_port=3000
for _ in $(seq 1 36); do
  if curl -fsS -m 5 "http://127.0.0.1:${app_port}/health" >/dev/null 2>&1; then
    echo "Deploy OK: the app answers on its health check."
    # 8. Remove only untagged leftovers of earlier builds. Never prune volumes.
    # A failed clean-up (e.g. the other project pruning at the same moment) must not
    # turn a good deploy red.
    docker image prune -f >/dev/null || echo "warning: image clean-up failed; the deploy itself succeeded." >&2
    exit 0
  fi
  sleep 5
done

echo "error: the app did not answer its health check within 180 s." >&2
echo "On the Pi, run: docker compose logs --tail 100 app   (in the deploy directory)" >&2
docker compose ps --format '{{.Service}}: {{.Status}}' >&2
exit 1
