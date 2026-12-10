#!/bin/zsh
# 입력창(prompt.js)을 띄워 Bitwarden 금고 keyring 폴더에 항목을 저장한다. 같은 이름이 있으면 그 값으로 창을 채우고 고친다.
# 사용: save.sh [keyring/NAME] [사용자 이름] [웹사이트] [메모]   (인자가 비면 기존 항목 값으로 채움)
# 출력: 저장한 제목 · 사용자 이름 · 웹사이트 · 메모와 암호 길이. 암호는 출력하지 않는다
# 저장은 온라인에서만 된다(오프라인이면 종료 코드 2). 잠금 해제가 필요하면 셋업 창(bw.js setup)을 먼저 띄운다
set -u
dir=${0:A:h}
title=${1:-keyring/}
name=${title#keyring/}

# 잠금 해제가 안 됐으면 셋업 창부터
if ! osascript -l JavaScript "$dir/bw.js" status 2> /dev/null | grep -q '^잠금 해제: 됨'; then
  print 'Bitwarden 잠금 해제가 필요해 셋업 창을 띄움'
  osascript -l JavaScript "$dir/bw.js" setup || exit 1
fi

# 기존 항목이 있으면 비어 있는 제안값을 그 속성으로 채움
user=${2:-}
site=${3:-}
memo=${4:-}
if [[ -n $name ]] && osascript -l JavaScript "$dir/bw.js" has "$name" > /dev/null 2>&1; then
  [[ -z $user ]] && user=$(osascript -l JavaScript "$dir/bw.js" get "$name" user)
  [[ -z $site ]] && site=$(osascript -l JavaScript "$dir/bw.js" get "$name" site)
  [[ -z $memo ]] && memo=$(osascript -l JavaScript "$dir/bw.js" get "$name" memo)
fi

# 입력창 상단 셋업 버튼(종료 코드 3)을 누르면 셋업 창을 띄운 뒤, 넘겨받은 제목 · 사용자 이름 · 웹사이트 · 메모로 입력창을 다시 연다
while true; do
  out=$(osascript -l JavaScript "$dir/prompt.js" "$title" "$user" "$site" "$memo" 2> /dev/null)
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
# 입력창 출력(제목 · 사용자 이름 · 웹사이트 · 메모 한 줄씩, 나머지 전부가 암호)을 그대로 bw.js put 의 표준 입력으로 넘긴다. 값은 화면에 나오지 않는다
print -rn -- "$out" | osascript -l JavaScript "$dir/bw.js" put
rc=${pipestatus[2]}
unset out
exit $rc
