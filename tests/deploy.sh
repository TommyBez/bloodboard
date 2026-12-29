#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work"/{scripts,node_modules/.bin}
cp bb "$work/"
cp scripts/deploy "$work/scripts/"
cd "$work"
unset BOARD_URL
export PATH="$work/node_modules/.bin:$PATH"
cat >node_modules/.bin/vercel <<'CLI'
#!/usr/bin/env bash
set -euo pipefail
echo "$*" >>calls
case "$*" in
  'api --scope acme /v10/projects -X POST --input -')
    jq -e --arg paths "${EXPECTED:-dev/api}" --arg write "${WRITE:-0}" '.name=="ops" and .ssoProtection.deploymentType=="all" and .oidcTokenConfig.enabled and
      .framework=="container" and .publicSource==false and
      all(.environmentVariables[]; .target==["production"]) and
      ((.environmentVariables | from_entries)=={PORT:"8080",BLOODBOARD_MODE:"vercel",
       BLOODBOARD_CHANNELS:$paths,BLOODBOARD_ACCESS:"vercel",BOARD_NAME:"team-board",BLOODBOARD_WRITE:$write})' >/dev/null
    echo '{"id":"prj_test"}' ;;
  'api --scope acme /v9/projects/ops'|'api --scope acme /v9/projects/prj_test')
    jq -cn --arg policy "${POLICY:-all}" '{id:"prj_test",framework:"container",autoExposeSystemEnvs:true,
      ssoProtection:{deploymentType:$policy},oidcTokenConfig:{enabled:true},
      env:(["PORT","BLOODBOARD_ACCESS","BLOODBOARD_MODE","BOARD_NAME","BLOODBOARD_CHANNELS","BLOODBOARD_WRITE"]
        |map({key:.,target:["production"]}))}' ;;
  'deploy --scope acme --project prj_test --prod --dry --json')
    jq -cn --arg path "${EXTRA:-bb}" '{framework:{slug:"container"},fileCount:7,
      files:(["Dockerfile","vercel.json","app/main.blood","scripts/start-container",
        "stores/json/package.blood","stores/vercel/package.blood",$path] |map({path:.}))}' ;;
  'deploy --scope acme --project prj_test --prod --yes') touch published ;;
  *) touch unexpected; exit 45 ;;
esac
CLI
cat >node_modules/.bin/vb <<'CLI'
#!/usr/bin/env bash
set -euo pipefail
echo "$*" >>calls
[[ $1 == --scope && $2 == acme && $3 == --name && $4 == team-board ]]
shift 4
case "$*" in
  'channels list dev/api --json') echo '{"channels":[{"path":"dev/api"}]}' ;;
  'channels list design --json') echo '{"channels":[{"path":"design"}]}' ;;
  'channels list missing --json') echo '{"channels":[]}' ;;
  'grants create '*|'grants explain '*)
    action=$2
    shift 2
    if [[ $action == explain ]]; then channel=$1; shift; else : >grants; fi
    project= target= json=
    while (( $# )); do
      case $1 in
        --project) project=$2; shift ;;
        --environment) target=$2; shift ;;
        --can) [[ $action == create ]]; echo "$2" >>grants; shift ;;
        --json) json=1 ;;
        *) touch unexpected; exit 46 ;;
      esac
      shift
    done
    [[ $project == prj_test && $target == production && $json == 1 && -s grants ]] || { touch unexpected; exit 46; }
    if [[ $action == create ]]; then exit; fi
    rights=$(awk -F= -v c="$channel" '$1 == c {print $2}' grants)
    if [[ $channel == design ]]; then rights=${SECOND:-$rights}; else rights=${RIGHT:-$rights}; fi
    jq -cn --arg c "$channel" --arg rights "$rights" \
      '{explanation:{level:"principal",can:($rights|split(",")),pattern:$c}}' ;;
  *) touch unexpected; exit 46 ;;
esac
CLI
chmod +x node_modules/.bin/{vercel,vb}
./bb deploy --check acme ops
[[ ! -e published && ! -e grants ]]
grep -q '/v9/projects/ops' calls
grep -q -- '--dry' calls
reject_publish() {
  if "$@" >log 2>&1 || [[ -e published || -e unexpected ]]; then
    cat log >&2
    echo "Unexpected deployment behavior for $*" >&2
    exit 1
  fi
}
reject_publish env POLICY=standard ./bb deploy --prod acme ops
reject_publish ./bb deploy --prod acme ops --write
reject_publish ./bb deploy --prod acme ops --create team-board dev/api --admin
reject_publish env EXTRA=app/.env.local ./bb deploy --prod acme ops
for invalid in 'dev/*' 'dev/api,*' 'dev/api,dev/api' 'dev/api,' ',dev/api' 'dev/api,,design' 'dev/api,design/' 'dev/api,missing' $'dev/api\ndesign'; do
  reject_publish ./bb deploy --prod acme ops --create team-board "$invalid"
done
if grep -q '/v10/projects' calls; then echo "Created a project before validating all channels" >&2; exit 1; fi
reject_publish env RIGHT=post ./bb deploy --prod acme ops --create team-board dev/api
reject_publish env EXPECTED=dev/api,design SECOND=post ./bb deploy --prod acme ops --create team-board dev/api,design
reject_publish env EXPECTED=dev/api,design WRITE=1 SECOND=read ./bb deploy --prod acme ops --create team-board dev/api,design --write
reject_publish env EXPECTED=dev/api,design WRITE=1 RIGHT=read,post,label SECOND=read,post,label,manage ./bb deploy --prod acme ops --create team-board dev/api,design --write
check_grants() {
  local expected=$1
  shift
  : >grants
  "$@"
  [[ -e published ]]
  diff -u <(echo "$expected" | sort) <(sort grants)
  mv published previous
}
check_grants $'*=none\ndev/api=read' ./bb deploy --prod acme ops --create team-board dev/api
check_grants $'*=none\ndev/api=read\ndesign=read' \
  env EXPECTED=dev/api,design ./bb deploy --prod acme ops --create team-board dev/api,design
check_grants $'*=none\ndev/api=read,post,label\ndesign=read,post,label' \
  env EXPECTED=dev/api,design WRITE=1 SECOND=post,label,read ./bb deploy --prod acme ops --create team-board dev/api,design --write
echo "Deployment and fail-closed configuration checks passed."
