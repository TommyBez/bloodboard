#!/usr/bin/env bash
set -euo pipefail
base=$PWD
app_pattern='^[a-z][a-z0-9_]*$'
cd "$(dirname "$0")"

usage() {
  cat <<'HELP'
Bloodboard   Agent dashboards in Blood

  ./bb demo [app]             Start an in-memory Vercel Board
  ./bb json [app] [file]      Open a read-only snapshot, without Node
  ./bb custom NAME            Serve a user-defined Blood store, without Node
  ./bb new NAME [--store]     Create a dashboard or a custom store in examples/
  ./bb dev [app]              Build and serve using BLOODBOARD_MODE
  ./bb start [app]            Run an existing build
  ./bb build [app]            Compile the dashboard and examples, or one app
  ./bb deploy --help          Check or publish a protected Vercel project

Edit app/main.blood to customize your dashboard. PORT defaults to 3000.
HELP
}

case ${1:-demo} in
  -h|--help|help) usage; exit ;;
  build) shift; exec scripts/build "$@" ;;
  deploy) shift; exec scripts/deploy "$@" ;;
  new)
    name=${2:-}
    if [[ ! "$name" =~ $app_pattern || ( $# != 2 && ( $# != 3 || $3 != --store ) ) ]]; then
      echo "Use a lowercase Blood package name, e.g. ./bb new triage" >&2
      exit 1
    fi
    case "$name" in
      console|bloodboard|server|vercel|runner|snapshot|html|http|tls|schedule|std|blood)
        echo "Package name '$name' is reserved." >&2; exit 1 ;;
    esac
    dir=examples/$name
    title=$(echo "$name" | awk -F '_' '{for(i=1;i<=NF;i++) printf "%s%s%s",(i>1?" ":""),toupper(substr($i,1,1)),substr($i,2)}')
    if [[ ${3:-} == --store ]]; then
      template=queue
      run="./bb custom $name"
    else
      template=pulse
      run="./bb dev $name or ./bb json $name"
    fi
    mkdir "$dir"
    for file in examples/"$template"/*.blood; do
      sed -E -e "s/^namespace $template$/namespace $name/" \
        -e "s/(name: |runner\\.(run|serve)\\()\"$template\"/\\1\"$name\"/" \
        -e "s/name: \"(Queue|Pulse)\"/name: \"$title\"/" \
        -e "s#examples/$template/#examples/$name/#g" "$file" > "$dir/${file##*/}"
    done
    cp "examples/$template/style.css" "$dir/"
    if [[ $template == queue ]]; then cp examples/queue/jobs.json "$dir/"; fi
    echo "Edit $dir/main.blood and run $run"
    exit ;;
  custom) [[ $# == 2 ]] || { usage >&2; exit 1; }; export BLOODBOARD_MODE=custom ;;
  demo) export BLOODBOARD_MODE=demo ;;
  json)
    export BLOODBOARD_MODE=json
    if [[ $# == 2 && $2 == *.json ]]; then set -- json console "$2"; fi
    if [[ $# -gt 3 ]]; then usage >&2; exit 1; fi
    if [[ $# -eq 3 ]]; then
      if [[ $3 == /* ]]; then export BLOODBOARD_FILE=$3; else export BLOODBOARD_FILE="$base/$3"; fi
      set -- json "$2"
    fi ;;
  dev|start) ;;
  *) usage >&2; exit 1 ;;
esac
if [[ $# -gt 2 ]]; then usage >&2; exit 1; fi
app=${2:-console}
if [[ ${1:-demo} != start ]]; then
  scripts/build "$app"
elif [[ $app != console && ( ! $app =~ $app_pattern || ! -f "examples/$app/package.blood" ) ]]; then
  echo "Unknown app '$app'" >&2; exit 1
fi
[[ -x ".build/$app" ]] || { echo "Run ./bb build $app first." >&2; exit 1; }
if [[ ${BLOODBOARD_MODE:-} == json || ${BLOODBOARD_MODE:-} == custom ]]; then exec ".build/$app"; fi
if [[ ! -d node_modules/@vercel/board ]]; then
  echo "Run pnpm install --frozen-lockfile for Vercel Board, or use ./bb json." >&2
  exit 1
fi
exec node runtime/vercel.mjs "$app"
