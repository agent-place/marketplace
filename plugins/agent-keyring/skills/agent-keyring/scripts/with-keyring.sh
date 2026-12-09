#!/bin/zsh
# 필요한 키체인 keyring/<NAME> 항목(옮기기 전 예전 접두어 aisecrets/ · env/ 포함)의 필요한 칸만 읽어
# 환경 변수(<NAME>_USER · <NAME>_PW · <NAME>_URL · <NAME>_MEMO)로 넣고 명령 하나를 실행한다.
# 2.2.0 부터 셸 시작 때 환경 변수로 올리지 않으므로, 비밀 값이 필요한 명령은 모두 이 스크립트로 실행한다.
# 변수는 그 명령(과 하위 프로세스)에만 있고, 명령이 끝나면 사라진다.
# 사용: with-keyring.sh NAME[:칸+칸][,NAME...] 명령 [인자...]
#   칸: USER · PW · URL · MEMO. 생략하면 USER+PW+URL (메모는 명령에 필요 없어 넣지 않음). PW 를 고르지 않으면 암호는 읽지도 않는다
#   with-keyring.sh JIRA sh -c 'curl -u "$JIRA_USER:$JIRA_PW" "$JIRA_URL/rest/api/3/myself"'
#   with-keyring.sh GITHUB:PW sh -c 'curl -H "Authorization: Bearer $GITHUB_PW" https://api.github.com/user'
#   변수를 인자 안에서 쓰려면 sh -c 로 감싼다 (바깥 셸이 먼저 풀지 않게 작은따옴표)
# 종료 코드는 실행한 명령의 종료 코드. 없는 항목 · 규칙에 맞지 않는 이름 · 모르는 칸이면 명령을 실행하지 않고 종료 코드 44
# 항목이 없으면 자동 받기(sync.sh --pull miss)를 한 번 하고 다시 찾는다(자동 동기화가 켜져 있고 마지막 동기화 · 받기가 1시간보다 오래됐을 때)
set -u
dir=${0:A:h}
if (( $# < 2 )); then
  print -u2 '사용: with-keyring.sh NAME[:칸+칸][,NAME...] 명령 [인자...]'
  exit 2
fi
specs=(${(s:,:)1})
(( ${#specs} )) || { print -u2 '항목 이름이 필요함 (예: JIRA, GITHUB:PW, JIRA,DB:USER+PW)'; exit 44; }
# Bitwarden 저장소(config.json 의 store 가 bitwarden): bw.js env 가 고른 칸의 값을 fd 3 으로 내면(NUL 구분)
# 이 셸에서 환경 변수로 넣고 명령을 exec 한다. 값은 파이프로만 오가고 화면 · 인자에 드러나지 않는다.
# 명령 실행을 bw.js(NSTask)에 맡기지 않는 것은 NSTask 가 인자의 한글을 자모 분리형(NFD)으로 바꿔 넘기기 때문이다.
# 없는 항목이면 자동 받기 뒤 한 번 더 찾는다. 잠금 해제가 필요하면 종료 코드 4
conf_file=${KS_CONF_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/agent-keyring}/config.json
if [[ -r $conf_file ]] && grep -qE '"store"[[:space:]]*:[[:space:]]*"bitwarden"' "$conf_file"; then
  # 끝의 NUL 이 명령 치환에서 지워지지 않게 x 를 붙였다 뗀다. 안내(표준 오류)는 파일에 받아 실패할 때만 낸다.
  # 항목이 없으면(44) 자동 받기 뒤 한 번 더
  errf=$(mktemp -t agent-keyring)
  ks_env() {
    kv_all=$(osascript -l JavaScript "$dir/bw.js" env "$1" 3>&1 1>&2 2> "$errf"; rc=$?; print -n x; exit $rc)
    rc=$?
  }
  ks_env "$1"
  if (( rc == 44 )); then
    zsh "$dir/sync.sh" --pull miss >&2
    ks_env "$1"
  fi
  if (( rc != 0 )); then
    cat "$errf" >&2
    rm -f "$errf"
    exit $rc
  fi
  rm -f "$errf"
  for kv in "${(@0)${kv_all%x}}"; do
    [[ -n $kv ]] && export "$kv"
  done
  unset kv kv_all rc specs conf_file errf
  shift
  exec "$@"
fi
shift
source "$dir/pw.zsh"
for spec in $specs; do
  name=${spec%%:*}
  if [[ $spec == *:* ]]; then
    fields=(${(s:+:)${(U)spec#*:}})
  else
    fields=(USER PW URL)
  fi
  if [[ ! $name =~ '^[A-Z0-9_]+$' || $name == KS_* ]]; then
    print -u2 "쓸 수 없는 이름: $name"
    exit 44
  fi
  (( ${#fields} )) || { print -u2 "칸이 비어 있음: $spec"; exit 44; }
  for f in $fields; do
    [[ $f == (USER|PW|URL|MEMO) ]] || { print -u2 "모르는 칸: $f (USER · PW · URL · MEMO)"; exit 44; }
  done
  svc=$(osascript -l JavaScript "$dir/kc.js" svc "$name" 2> /dev/null)
  if (( $? )); then
    # 없으면 자동 받기(다른 PC 가 막 올렸을 수 있음) 뒤 한 번 더 찾음. 받기 결과는 표준 오류로
    zsh "$dir/sync.sh" --pull miss >&2
    (( $? == 3 )) && svc=$(osascript -l JavaScript "$dir/kc.js" svc "$name" 2> /dev/null)
    [[ -n $svc ]] || { print -u2 "없음: keyring/$name"; exit 44; }
  fi
  # 사용자 이름은 암호를 찾을 때 계정으로도 쓰므로 USER · PW 중 하나라도 고르면 읽음
  user=
  if (( ${fields[(I)USER]} || ${fields[(I)PW]} )); then
    user=$(osascript -l JavaScript "$dir/kc.js" get "$name" user)
  fi
  for f in $fields; do
    case $f in
      USER) export "${name}_USER=$user" ;;
      PW)
        ks_pw_read "$svc" "$user" || { print -u2 "읽기 실패: keyring/$name"; exit 44; }
        export "${name}_PW=$REPLY"
        unset REPLY
        ;;
      URL)
        v=$(osascript -l JavaScript "$dir/kc.js" get "$name" site)
        if [[ -n $v ]]; then export "${name}_URL=$v"; fi
        ;;
      MEMO)
        v=$(osascript -l JavaScript "$dir/kc.js" get "$name" memo)
        if [[ -n $v ]]; then export "${name}_MEMO=$v"; fi
        ;;
    esac
  done
done
unset spec name fields f svc user v specs
exec "$@"
