#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
pid=
stop_app() {
  if [[ -n $pid ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; pid=; fi
}
clean_starter() { stop_app; rm -rf "$work"; }
trap clean_starter EXIT
mkdir -p "$work"/{.build,examples}
for compiler in "$PWD"/.build/blood-*/blood; do
  if [[ -x $compiler ]]; then ln -s "${compiler%/blood}" "$work/.build/"; fi
done
cp -R app bb bloodboard cli package.lock runtime scripts server stores workspace.blood "$work/"
cp -R examples/{board.json,queue,pulse} "$work/examples/"
awk '/^```blood$/{code=1; next} /^```$/ && code {exit} code' docs/dashboards.md >"$work/app/main.blood"
cd "$work"
echo ':root { --accent: #123abc }' >>app/style.css
echo '<svg xmlns="http://www.w3.org/2000/svg"><title>Custom mark</title></svg>' >app/logo.svg
./bb new triage
./bb new jobs --store
for invalid in triage server ../invalid; do
  if ./bb new "$invalid" 2>/dev/null; then echo "Accepted invalid name $invalid" >&2; exit 1; fi
done
mv examples/{pulse,queue} .
./bb build
scripts/blood test jobs
[[ ! -e node_modules ]]
mkdir sources
mv scripts app/package.blood sources/

mkfifo server.log
start_app() {
  stop_app
  env -i PATH="$PATH" PORT=0 BLOODBOARD_MODE="$1" BLOODBOARD_TITLE="$3" ./bb start "$2" 2>server.log &
  pid=$!
  while IFS= read -rt 10 line; do
    if [[ $line =~ http://127\.0\.0\.1:[0-9]+ ]]; then url=${BASH_REMATCH[0]}; return; fi
    echo "$line" >&2
  done <server.log
  echo "No startup URL from $2" >&2
  exit 1
}
start_app json console 'Launch & <Ops>'
home=$(curl -fsS "$url/")
[[ $home == *'Launch &amp; &lt;Ops&gt;'* && $home != *'/tasks?'* && $home != *'/activity?'* && $home != *'<script'* ]]
[[ $(curl -s -o /dev/null -w '%{http_code}' "$url/tasks") == 404 ]]
[[ $(curl -fsS "$url/_bb/board.css") == *'#123abc'* ]]
[[ $(curl -fsS "$url/_bb/logo.svg") == *'Custom mark'* ]]
web=$(curl -fsS "$url/web")
[[ $web == *'Polish mobile navigation'* && $web != *'Review pricing page copy'* ]]
[[ $(curl -fsS "$url/release") == *'Blocked on this page · 1'* ]]
start_app json triage ''
[[ $(curl -fsS "$url/") == *'Triage'* ]]
start_app custom jobs ''
[[ $(curl -fsS "$url/") == *'Review the checkout flow'* ]]
echo "Customization, generated feed and custom store passed without Node."
