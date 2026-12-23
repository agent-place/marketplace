#!/bin/zsh
# 입력창(prompt.js)을 띄워 키체인 keyring/<NAME> 항목을 저장한다. 같은 이름이 있으면 그 값으로 창을 채우고 덮어쓴다.
# 예전 접두어(aisecrets/ · env/) 항목이 있으면 그 값으로 채우고, 저장한 뒤 지운다(그 항목은 keyring/ 로 옮겨짐)
# 사용: save.sh [keyring/NAME] [사용자 이름] [웹사이트] [메모]   (인자가 비면 기존 항목 값으로 채움. aisecrets/NAME · env/NAME 도 받음)
# 출력: 저장한 제목 · 사용자 이름 · 웹사이트 · 메모와 암호 길이. 암호는 출력하지 않는다
# 잠금(Touch ID)을 쓰고 잠겨 있으면 입력창을 띄우기 전에 잠금 해제를 받는다. 받지 못하면 종료 코드 6
set -u
dir=${0:A:h}
source "$dir/autosync.zsh"
source "$dir/pw.zsh"
title=${1:-keyring/}
[[ $title == env/* ]] && title=keyring/${title#env/}
[[ $title == aisecrets/* ]] && title=keyring/${title#aisecrets/}
name=${title#keyring/}

# 기존 항목이 있으면 비어 있는 제안값을 그 속성으로 채움
user=${2:-}
site=${3:-}
memo=${4:-}
if [[ -n $name ]] && osascript -l JavaScript "$dir/kc.js" svc "$name" > /dev/null 2>&1; then
  [[ -z $user ]] && user=$(osascript -l JavaScript "$dir/kc.js" get "$name" user)
  [[ -z $site ]] && site=$(osascript -l JavaScript "$dir/kc.js" get "$name" site)
  [[ -z $memo ]] && memo=$(osascript -l JavaScript "$dir/kc.js" get "$name" memo)
fi

# 잠겨 있으면 입력창을 띄우기 전에 잠금 해제(입력한 값을 봉인해야 하므로). 잠김 문구는 ksagent 가 표준 오류로 낸다
ks_lock_unlock
rc=$?
(( rc == 0 )) || exit $rc

# 입력창 상단 셋업 버튼(종료 코드 3)을 누르면 셋업 창을 띄운 뒤, 넘겨받은 제목 · 사용자 이름 · 웹사이트 · 메모로 입력창을 다시 연다
while true; do
  out=$(osascript -l JavaScript "$dir/prompt.js" "$title" "$user" "$site" "$memo" 2>/dev/null)
  rc=$?
  (( rc == 3 )) || break
  lines=("${(@f)out}")
  title=${lines[1]:-keyring/}
  user=${lines[2]:-}
  site=${lines[3]:-}
  memo=${lines[4]:-}
  unset out lines
  osascript -l JavaScript "$dir/bw.js" setup
done
(( rc == 0 )) || { unset out; print "취소됨"; exit 1; }
lines=("${(@f)out}")
title=${lines[1]:-}
user=${lines[2]:-}
site=${lines[3]:-}
memo=${lines[4]:-}
# 암호는 맨 끝 칸이라 앞 네 줄 뒤의 나머지 전부(줄바꿈 포함)를 읽음. 명령 치환이 지우는 맨 끝 줄바꿈은 남지 않는다
pw=''
(( ${#lines} >= 5 )) && pw=${out#*$'\n'*$'\n'*$'\n'*$'\n'}
unset out lines

[[ $title == env/* ]] && title=keyring/${title#env/}
[[ $title == aisecrets/* ]] && title=keyring/${title#aisecrets/}
if [[ ! $title =~ '^keyring/[A-Z0-9_]+$' ]]; then
  unset pw
  print "제목 규칙에 맞지 않음: $title (keyring/ 뒤 영문 대문자 · 숫자 · _)"
  exit 1
fi
if [[ -z $user || -z $pw ]]; then
  unset pw
  print "사용자 이름 · 암호가 비어 있어 저장하지 않음"
  exit 1
fi
# Windows 자격 증명 한도와 맞춤(메모 256자, 웹사이트 256바이트). 넘으면 Windows PC 로 동기화되지 않음
# 글자 수는 실행 환경의 로캘과 무관하게 UTF-8 로 셈
memo_len=$(print -rn -- "$memo" | LC_ALL=en_US.UTF-8 wc -m | tr -d ' ')
if (( memo_len > 256 )); then
  unset pw
  print "메모가 256자를 넘어 저장하지 않음 (${memo_len}자)"
  exit 1
fi
if (( $(print -rn -- "$site" | wc -c) > 256 )); then
  unset pw
  print "웹사이트가 256바이트를 넘어 저장하지 않음"
  exit 1
fi

# 같은 keyring/ 이름의 예전 사용자 이름(사용자 이름을 바꿔 저장하면 예전 항목을 지움)
old_user=$(ks_acct "$title")
ks_pw_write "$title" "$user" "$site" "$memo" "$pw"
rc=$?
unset pw
if (( rc == 6 )); then
  # 잠김 문구는 ksagent 가 표준 오류로 냈다
  exit 6
elif (( rc == 2 )); then
  print "저장 실패: 명령 줄이 너무 김 (사용자 이름 · 웹사이트 · 메모를 줄임)"
  exit 1
elif (( rc != 0 )); then
  print "저장 실패"
  exit 1
fi
# 사용자 이름을 바꿨으면 예전 항목을 지워 이름당 항목 하나를 유지
if [[ -n $old_user && $old_user != "$user" ]]; then
  security delete-generic-password -a "$old_user" -s "$title" ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} > /dev/null 2>&1
fi
# 예전 접두어에 같은 이름이 남아 있으면 지움 (keyring/ 로 옮겨짐)
for old in aisecrets env; do security delete-generic-password -s "$old/${title#keyring/}" ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} > /dev/null 2>&1; done
print "제목: $title"
print "사용자 이름: $user"
print "웹사이트: $site"
print "메모: $memo"
ks_pw_read "$title" "$user" && print "암호 길이: ${#REPLY}"
unset REPLY
ks_autosync
