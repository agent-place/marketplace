#!/bin/zsh
# Bitwarden 금고 keyring 폴더 항목의 필요한 칸만 읽어 환경 변수(<NAME>_USER · <NAME>_PW · <NAME>_URL · <NAME>_MEMO)로 넣고 명령 하나를 실행한다.
# 변수는 그 명령(과 하위 프로세스)에만 있고, 명령이 끝나면 사라진다. 비밀 값이 필요한 명령은 모두 이 스크립트로 실행한다.
# 사용: with-keyring.sh NAME[:칸+칸][,NAME...] 명령 [인자...]
#   칸: USER · PW · URL · MEMO. 생략하면 USER+PW+URL (메모는 명령에 필요 없어 넣지 않음). PW 를 고르지 않으면 암호는 복호화하지 않는다
#   with-keyring.sh JIRA sh -c 'curl -u "$JIRA_USER:$JIRA_PW" "$JIRA_URL/rest/api/3/myself"'
#   with-keyring.sh GITHUB:PW sh -c 'curl -H "Authorization: Bearer $GITHUB_PW" https://api.github.com/user'
#   변수를 인자 안에서 쓰려면 sh -c 로 감싼다 (바깥 셸이 먼저 풀지 않게 작은따옴표)
# 종료 코드는 실행한 명령의 종료 코드. 없는 항목 · 규칙에 맞지 않는 이름 · 모르는 칸이면 명령을 실행하지 않고 종료 코드 44, 잠금 해제가 필요하면 4
# 항목이 없으면 자동 받기(sync.sh --pull miss, 마지막으로 받은 지 1시간이 지났을 때)를 한 번 하고 다시 찾는다
#
# 값은 bw.js env 가 fd 3 으로 낸 것(NUL 구분)을 이 셸에서 받아 환경 변수로 넣고 명령을 exec 한다. 값은 파이프로만 오가고 화면 · 인자에 드러나지 않는다.
# 명령 실행을 bw.js(NSTask)에 맡기지 않는 것은 NSTask 가 인자 · 환경 변수의 한글을 자모 분리형(NFD)으로 바꿔 넘기기 때문이다
set -u
dir=${0:A:h}
if (( $# < 2 )); then
  print -u2 '사용: with-keyring.sh NAME[:칸+칸][,NAME...] 명령 [인자...]'
  exit 2
fi
[[ -n ${1//,/} ]] || { print -u2 '항목 이름이 필요함 (예: JIRA, GITHUB:PW, JIRA,DB:USER+PW)'; exit 44; }
# 끝의 NUL 이 명령 치환에서 지워지지 않게 x 를 붙였다 뗀다. 안내(표준 오류)는 파일에 받아 실패할 때만 낸다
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
unset kv kv_all rc errf
unfunction ks_env
shift
exec "$@"
