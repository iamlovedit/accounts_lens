#!/usr/bin/env bash
set -euo pipefail

image="${1:?Usage: bash scripts/verify-image.sh IMAGE}"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
project="accounts-lens-smoke-$$-$RANDOM"
compose=(docker compose --env-file /dev/null -f "$script_dir/../compose.yaml" -p "$project")
app="$project-app"

cleanup() {
  local status=$?
  if (( status != 0 )); then
    docker logs "$app" >&2 || true
  fi
  docker rm -fv "$app" >/dev/null 2>&1 || true
  "${compose[@]}" down --volumes >/dev/null
}
trap cleanup EXIT

export POSTGRES_DB=accounts-lens POSTGRES_USER=postgres
export POSTGRES_PORT=0 REDIS_PORT=0
POSTGRES_PASSWORD="$(openssl rand -hex 16)"
REDIS_PASSWORD="$(openssl rand -hex 16)"
Transport__WrappingKey="$(openssl rand -base64 32)"
export POSTGRES_PASSWORD REDIS_PASSWORD Transport__WrappingKey
export ConnectionStrings__Postgres="Host=postgres;Database=$POSTGRES_DB;Username=$POSTGRES_USER;Password=$POSTGRES_PASSWORD"
export ConnectionStrings__Redis="redis:6379,password=$REDIS_PASSWORD"

"${compose[@]}" up -d --wait --wait-timeout 90 postgres redis
docker run -d --name "$app" --network "${project}_default" -p 127.0.0.1::8080 \
  -e Transport__WrappingKey -e ConnectionStrings__Postgres -e ConnectionStrings__Redis "$image" >/dev/null

url="http://$(docker port "$app" 8080/tcp)"
http=(curl --noproxy '*' --silent --show-error --max-time 5)
"${http[@]}" --fail --retry 15 --retry-delay 2 --retry-all-errors "$url/health/ready" >/dev/null
"${http[@]}" --fail "$url/health/live" >/dev/null

index="$("${http[@]}" --fail "$url/")"
test -n "$index"
test "$("${http[@]}" --fail "$url/accounts")" = "$index"
assets="$(printf '%s\n' "$index" | grep -oE '/assets/[^" ]+\.(css|js)')"
while IFS= read -r asset; do
  "${http[@]}" --fail "$url$asset" >/dev/null
done <<< "$assets"

for path in /assets/missing.js /api/missing /health/missing /swagger/missing /openapi/missing; do
  test "$("${http[@]}" --output /dev/null --write-out '%{http_code}' "$url$path")" = 404
done
test "$("${http[@]}" --request POST --output /dev/null --write-out '%{http_code}' "$url/accounts")" = 404
printf 'Image serves React, static assets, API routing and health checks.\n'
