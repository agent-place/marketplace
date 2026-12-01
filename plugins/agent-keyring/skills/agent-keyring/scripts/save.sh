#!/bin/zsh
# 입력창(prompt.js)을 띄워 키체인 keyring/<NAME> 항목을 저장한다. 같은 이름이 있으면 그 값으로 창을 채우고 덮어쓴다.
# 예전 접두어(aisecrets/ · env/) 항목이 있으면 그 값으로 채우고, 저장한 뒤 지운다(그 항목은 keyring/ 로 옮겨짐)
# 사용: save.sh [keyring/NAME] [사용자 이름] [웹사이트] [메모]   (인자가 비면 기존 항목 값으로 채움. aisecrets/NAME · env/NAME 도 받음)
# 출력: 저장한 제목 · 사용자 이름 · 웹사이트 · 메모와 암호 길이. 암호는 출력하지 않는다
set -u
dir=${0:A:h}
source "$dir/autosync.zsh"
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
  "$dir/settings.sh"
done
(( rc == 0 )) || { unset out; print "취소됨"; exit 1; }
lines=("${(@f)out}")
unset out
title=${lines[1]:-}
user=${lines[2]:-}
site=${lines[3]:-}
memo=${lines[4]:-}
pw=${lines[5]:-}
unset lines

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
# security -i 명령 줄은 큰따옴표로 감싸므로 " \ 가 있으면 깨짐
if [[ "$title$user$site$memo$pw" == *[\"\\]* ]]; then
  unset pw
  print "\" 또는 \\ 가 들어 있어 저장하지 않음"
  exit 1
fi

# 같은 keyring/ 이름의 예전 사용자 이름(사용자 이름을 바꿔 저장하면 예전 항목을 지움)
old_user=$(security find-generic-password -s "$title" 2>/dev/null | sed -n 's/^ *"acct"<blob>="\(.*\)"$/\1/p')
cmd="add-generic-password -U -a \"$user\" -s \"$title\" -l \"$title\""
[[ -n $site ]] && cmd+=" -G \"$site\""
[[ -n $memo ]] && cmd+=" -j \"$memo\""
print -r -- "$cmd -w \"$pw\"" | security -i > /dev/null
unset pw cmd

if ! security find-generic-password -a "$user" -s "$title" > /dev/null 2>&1; then
  print "저장 실패"
  exit 1
fi
# 사용자 이름을 바꿨으면 예전 항목을 지워 이름당 항목 하나를 유지
if [[ -n $old_user && $old_user != "$user" ]]; then
  security delete-generic-password -a "$old_user" -s "$title" > /dev/null 2>&1
fi
# 예전 접두어에 같은 이름이 남아 있으면 지움 (keyring/ 로 옮겨짐)
for old in aisecrets env; do security delete-generic-password -s "$old/${title#keyring/}" > /dev/null 2>&1; done
print "제목: $title"
print "사용자 이름: $user"
print "웹사이트: $site"
print "메모: $memo"
print "암호 길이: $(security find-generic-password -a "$user" -s "$title" -w | tr -d '\n' | wc -c | tr -d ' ')"
ks_autosync
