#!/usr/bin/env bash
# Real-nginx smoke test: web/nginx.conf must keep reaching the app after the app
# container is recreated with a new IP. nginx resolves a plain `proxy_pass http://app`
# once at startup; on the Pi a deploy recreated app, the new tailscale container took
# its old IP, and every /api request went to tailscale (502). Needs Docker; touches
# only containers and a network it creates. Usage (repo root):
#   bash scripts/smoke/nginx-upstream-smoke.sh
set -uo pipefail

NET=pa-smoke-nginx
NGINX=nginx:1.28-alpine   # same base as web/Dockerfile
CONF="$(cd "$(dirname "$0")/../.." && pwd)/web/nginx.conf"
STUB='server { listen 3000; location / { return 200 "app-ok\n"; } }'

cleanup() {
  docker rm -f pa-smoke-web pa-smoke-app1 pa-smoke-app2 pa-smoke-filler >/dev/null 2>&1
  docker network rm "$NET" >/dev/null 2>&1
}
trap cleanup EXIT
cleanup

stub_app() { # name, with network alias "app"
  docker run -d --name "$1" --network "$NET" --network-alias app "$NGINX" \
    sh -c "echo '$STUB' > /etc/nginx/conf.d/default.conf && nginx -g 'daemon off;'" >/dev/null
}
probe() { # status code of an /api request through the web container
  docker exec pa-smoke-web wget -q -S -O /dev/null http://127.0.0.1/api/probe 2>&1 \
    | awk '$1 ~ /^HTTP\//{print $2}' | tail -1
}

docker network create "$NET" >/dev/null
stub_app pa-smoke-app1
docker run -d --name pa-smoke-web --network "$NET" \
  -v "$CONF:/etc/nginx/conf.d/default.conf:ro" "$NGINX" >/dev/null
sleep 2
before=$(probe)

# Recreate the app: the old IP goes to an unrelated container, the app gets a new one.
docker rm -f pa-smoke-app1 >/dev/null
docker run -d --name pa-smoke-filler --network "$NET" "$NGINX" >/dev/null
stub_app pa-smoke-app2
sleep 12   # longer than the resolver's valid= time
after=$(probe)

echo "before app recreated: ${before:-none}"
echo "after app recreated:  ${after:-none}"
if [ "$before" = 200 ] && [ "$after" = 200 ]; then
  echo "PASS"
else
  echo "FAIL: nginx did not follow the app to its new address"
  exit 1
fi
