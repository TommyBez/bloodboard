#!/usr/bin/env bash
set -euo pipefail
image=${1:-bloodboard:local-check}
container=
cleanup_container() {
  local status=${1:-0}
  if [[ -n "$container" ]]; then
    if (( status != 0 )); then docker logs "$container" >&2 || true; fi
    docker rm --force "$container" >/dev/null
    container=
  fi
}
trap 'cleanup_container "$?"' EXIT

start_container() {
  container=$(docker run --pull=never --detach --read-only --tmpfs /tmp \
    -p 127.0.0.1::8080 "$@")
  url="http://$(docker port "$container" 8080/tcp)"
  [[ $(curl -fsS --max-time 2 --retry-all-errors --retry 20 --retry-delay 1 --retry-max-time 25 \
    "${headers[@]}" "$url/_bb/health") == ok ]]
}

headers=(-H 'Host: 127.0.0.1:8080')
start_container "$image"
page=$(curl -fsS "${headers[@]}" "$url/")
[[ $page == *'Agent overview'* && $page != *'<script'* ]]
[[ $(curl -s -o /dev/null -w '%{http_code}' -H 'Host: impostor.example' "$url/") == 403 ]]
[[ $(curl -fsS "${headers[@]}" "$url/_bb/ready") == ready ]]
cleanup_container

for setting in BLOODBOARD_MODE=vercel BLOODBOARD_MODE=custom BLOODBOARD_FILE=examples/board.json; do
  if output=$(docker run --pull=never --rm --read-only -e "$setting" -e BLOODBOARD_CHANNELS=work \
      -e BLOODBOARD_ORIGIN=https://dashboard.example "$image" 2>&1); then
    echo "Expected the container to exit with an error." >&2; exit 1
  fi
  [[ $output == *BLOODBOARD_ACCESS* ]]
done

# Keep the CLI credentials and database on tmpfs, isolated from the host.
board_start=$(cat <<'IN_CONTAINER'
mkfifo /tmp/board.log
node_modules/.bin/vb serve --dir /tmp/data --port 0 --no-inspect --no-open > /tmp/board.log &
# vb prints more than one line. Keep its pipe open after reading the URL.
exec 3</tmp/board.log
BOARD_URL=$(timeout 15 grep -m1 -o "http://127.0.0.1:[0-9]*/api/board" <&3)
cat <&3 &
exec 3<&-
test -n "$BOARD_URL"
export BOARD_URL
node_modules/.bin/vb tasks create work "Container check" >/dev/null
design=$(node_modules/.bin/vb tasks create design "Check the mobile layout")
node_modules/.bin/vb tasks block "$design" "Choose a layout" >/dev/null
exec /app/start
IN_CONTAINER
)
for write in 0 1; do
  access=(--env BLOODBOARD_ACCESS=vercel --env VERCEL=1 --env VERCEL_ENV=production --env VERCEL_PROJECT_PRODUCTION_URL=dashboard.example)
  headers=(-H 'Host: dashboard.example')
  if [[ $write == 1 ]]; then
    key='test-only-credential-with-32-characters'
    access=(--env BLOODBOARD_ACCESS=proxy --env BLOODBOARD_ORIGIN=https://dashboard.example --env BLOODBOARD_PROXY_KEY="$key")
    headers+=(-H "X-Bloodboard-Key: $key")
  fi
  start_container --env HOME=/tmp --env XDG_CONFIG_HOME=/tmp/config \
    --env BLOODBOARD_MODE=vercel --env BLOODBOARD_CHANNELS=work,design --env BLOODBOARD_TITLE="Ops & QA" \
    "${access[@]}" --env BLOODBOARD_WRITE="$write" \
    --entrypoint /bin/sh "$image" -ec "$board_start"
  if [[ $write == 1 ]]; then
    for path in / /_bb/logo.svg /_bb/health /_bb/ready /tasks; do
      [[ $(curl -s -o /dev/null -w '%{http_code}' -H 'Host: dashboard.example' "$url$path") == 403 ]]
    done
  fi
  [[ $(curl -fsS "${headers[@]}" "$url/_bb/ready") == ready ]]
  workspace=$(curl -fsS "${headers[@]}" "$url/")
  [[ $workspace == *'All channels'* && $workspace == *'Check the mobile layout'* && $workspace == *'data-page="/inbox"'* ]]
  page=$(curl -fsS "${headers[@]}" "$url/?channel=work")
  [[ $page == *'Ops &amp; QA'* && $page == *'Container check'* && $page == *'/_bb/live.js'* ]]
  [[ $page != *'Check the mobile layout'* ]]
  cursor=$(sed -n 's/.*data-cursor="\([^"]*\)".*/\1/p' <<< "$page")
  [[ -n $cursor ]]
  [[ $(curl -s -o /dev/null -w '%{http_code}' "${headers[@]}" "$url/?channel=private") == 404 ]]
  [[ $(curl -s -o /dev/null -w '%{http_code}' -H 'X-Forwarded-Host: dashboard.example' "$url/") == 403 ]]
  for origin in https://impostor.example https://dashboard.example; do
    expected=403
    if [[ $origin == https://dashboard.example && $write == 1 ]]; then expected=303; fi
    status=$(curl -s -o /dev/null -w '%{http_code}' "${headers[@]}" -H "Origin: $origin" \
      -d 'action=task&text=Created+in+container' "$url/tasks")
    [[ $status == "$expected" ]]
  done
  page=$(curl -fsS "${headers[@]}" "$url/tasks")
  if [[ $write == 1 ]]; then
    [[ $page == *'Created in container'* ]]
    refresh=$(curl -fsSi --max-time 8 "${headers[@]}" -H "X-Bloodboard-After: $cursor" "$url/tasks")
    [[ $refresh == *'x-bloodboard-live: 1'* && $refresh == *'Created in container'* ]]
  else
    [[ $page != *'Created in container'* ]]
  fi
  cleanup_container
done
echo 'Container snapshot, live Board, channel access and write policy passed.'
