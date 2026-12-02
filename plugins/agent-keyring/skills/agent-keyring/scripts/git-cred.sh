#!/bin/zsh
# git 자격 증명 도우미 (macOS). git 이 요청할 때 키체인 keyring/<NAME> 항목(옮기기 전 예전 접두어 포함)에서 사용자 이름 · 토큰을 꺼내 준다.
# sync.sh 가 git -c "credential.helper=!'<이 파일>' <NAME>" 로 등록한다. git 이 맨 끝에 동작(get · store · erase)을 붙여 호출하며 get 에만 응답한다.
# 사용자 이름 · 토큰은 git 이 셸로 실행하는 명령 문자열에 넣지 않고 이 스크립트 안에서만 다룬다
# (2.1.x 는 사용자 이름을 도우미 명령 문자열에 그대로 넣어, 동기화로 받은 항목의 사용자 이름에 셸 문법이 있으면 명령으로 실행될 수 있었음)
set -u
dir=${0:A:h}
name=${1:-}
action=${2:-}
[[ $action == get ]] || exit 0
cat > /dev/null
[[ $name =~ '^[A-Z0-9_]+$' ]] || exit 0
source "$dir/pw.zsh"
svc=$(osascript -l JavaScript "$dir/kc.js" svc "$name" 2> /dev/null) || exit 0
user=$(osascript -l JavaScript "$dir/kc.js" get "$name" user 2> /dev/null) || exit 0
ks_pw_read "$svc" "$user" || exit 0
# 줄바꿈이 든 값은 자격 증명 프로토콜에서 다른 줄(url= 등)로 읽히므로 주지 않음
if [[ $user == *[$'\r\n']* || $REPLY == *[$'\r\n']* ]]; then
  unset REPLY
  print -u2 "keyring/$name 의 사용자 이름 · 토큰에 줄바꿈이 있어 git 에 넘기지 않음"
  exit 0
fi
print -r -- "username=$user"
print -r -- "password=$REPLY"
unset REPLY
