#!/bin/zsh
# 키체인 keyring/<NAME> 항목의 암호(또는 사용자 이름)를 클립보드에 넣고, 정해진 시간 뒤 클립보드를 비운다.
# 값은 출력하지 않는다(AI 대화에 들어가지 않음). 사용자가 직접 붙여 넣을 때 쓴다
# 사용: copy.sh NAME[:PW|USER] [--clear 초]
#   칸: PW(기본) 또는 USER. --clear: 비울 때까지 초(기본 30, 0 이면 비우지 않음, 최대 600)
#   비우기는 그 사이 다른 것을 복사하지 않았을 때만 한다(클립보드 changeCount 비교, clip.js)
# 종료 코드: 0 복사함, 6 잠금 해제를 받지 못함, 1 변조 · 열기 실패 · 클립보드에 넣지 못함 · SSH 접속, 2 사용법 오류, 44 없는 항목 · 쓸 수 없는 이름 · 모르는 칸
# 잠금(Touch ID)을 쓰면 with-keyring.sh 와 같게 암호를 열 때 잠금 해제를 요청한다(잠금 제외 항목은 바로)
# SSH 로 들어온 명령이면 복사하지 않는다(클립보드는 이 Mac 의 것이라 원격 사용자가 붙여 넣을 수 없고, Mac 앞의 다른 사람이 볼 수 있음)
set -u
dir=${0:A:h}
spec=
secs=30
while (( $# )); do
  case $1 in
    --clear)
      (( $# >= 2 )) || { print -u2 '사용: copy.sh NAME[:PW|USER] [--clear 초]'; exit 2; }
      secs=$2
      shift 2
      ;;
    -*) print -u2 "모르는 옵션: $1"; exit 2 ;;
    *)
      [[ -z $spec ]] || { print -u2 '사용: copy.sh NAME[:PW|USER] [--clear 초]'; exit 2; }
      spec=$1
      shift
      ;;
  esac
done
[[ -n $spec ]] || { print -u2 '사용: copy.sh NAME[:PW|USER] [--clear 초]'; exit 2; }
if [[ ! $secs =~ '^[0-9]+$' ]] || (( secs > 600 )); then
  print -u2 "--clear 는 0~600 초: $secs"
  exit 2
fi
name=${spec%%:*}
field=PW
[[ $spec == *:* ]] && field=${(U)spec#*:}
if [[ ! $name =~ '^[A-Z0-9_]+$' || $name == KS_* ]]; then
  print -u2 "쓸 수 없는 이름: $name"
  exit 44
fi
[[ $field == (PW|USER) ]] || { print -u2 "모르는 칸: $field (PW · USER)"; exit 44; }
if [[ -n ${SSH_CONNECTION:-} || -n ${SSH_TTY:-} ]]; then
  print -u2 'SSH 접속에서는 복사하지 않습니다. 클립보드는 이 Mac 의 것이라 원격에서 붙여 넣을 수 없습니다'
  exit 1
fi
source "$dir/pw.zsh"
svc=$(osascript -l JavaScript "$dir/kc.js" svc "$name" 2> /dev/null)
if (( $? )); then
  # 없으면 자동 받기(다른 PC 가 막 올렸을 수 있음) 뒤 한 번 더 찾음. 받기 결과는 표준 오류로
  zsh "$dir/sync.sh" --pull miss >&2
  (( $? == 3 )) && svc=$(osascript -l JavaScript "$dir/kc.js" svc "$name" 2> /dev/null)
  [[ -n $svc ]] || { print -u2 "없음: keyring/$name"; exit 44; }
fi
user=$(osascript -l JavaScript "$dir/kc.js" get "$name" user)
if [[ $field == PW ]]; then
  ks_pw_read "$svc" "$user"
  rc=$?
  # 잠김(6) · 변조(3) · 열기 실패(5) 문구는 keyring 이 표준 오류로 이미 냈다
  (( rc == 6 )) && exit 6
  (( rc == 3 || rc == 5 )) && exit 1
  (( rc == 0 )) || { print -u2 "읽기 실패: keyring/$name"; exit 44; }
  label=암호를
else
  REPLY=$user
  label='사용자 이름을'
fi
# 값은 내장 명령 print 로 표준 입력에 넘긴다(프로세스 인자 · 환경 변수에 남기지 않음)
count=$(print -rn -- "$REPLY" | osascript -l JavaScript "$dir/clip.js" set 2>&1)
rc=$?
unset REPLY user
if (( rc )) || [[ ! $count =~ '^[0-9]+$' ]]; then
  print -u2 "클립보드에 넣지 못함: ${count:-알 수 없는 오류}"
  exit 1
fi
if (( secs )); then
  # 이 명령이 끝나도 남는 뒤 작업으로 비운다(그 사이 다른 것을 복사했으면 그대로 둠)
  ( sleep $secs; osascript -l JavaScript "$dir/clip.js" clear "$count" ) > /dev/null 2>&1 < /dev/null &!
  print "keyring/$name 의 ${label} 클립보드에 복사했습니다. ${secs}초 뒤 지웁니다."
else
  print "keyring/$name 의 ${label} 클립보드에 복사했습니다. 자동으로 지우지 않습니다."
fi
