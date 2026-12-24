#!/bin/zsh
# 키체인 keyring/<NAME> 항목의 사용자 이름 · 웹사이트 · 메모 중 준 칸만 고친다. 입력창을 띄우지 않고 암호는 그대로 둔다.
# 암호는 이 스크립트 안에서만 읽어 같은 값으로 다시 쓰고, 출력하지 않는다. 예전 접두어(aisecrets/ · env/) 항목이면 keyring/ 로 옮긴다
# 사용: edit.sh NAME [--user 사용자 이름] [--site 웹사이트] [--memo 메모]   (접두어 없이 이름만. 빈 문자열을 주면 그 칸을 비움. 사용자 이름은 비울 수 없음)
# 출력: 고친 칸과 저장한 제목 · 사용자 이름 · 웹사이트 · 메모, 암호 길이. 바뀐 칸이 없으면 "바뀐 칸 없음"
# 종료 코드: 0 성공(바뀐 칸 없음 포함), 1 실패(항목 변조 포함), 2 사용법 오류, 6 잠금 해제를 받지 못함(Touch ID), 44 항목 없음
set -u
dir=${0:A:h}
source "$dir/autosync.zsh"
source "$dir/pw.zsh"
usage='사용: edit.sh NAME [--user 사용자 이름] [--site 웹사이트] [--memo 메모]'
name=${1:-}
name=${name#keyring/}
[[ -n $name ]] || { print "$usage"; exit 2; }
shift
typeset -A set_to
while (( $# )); do
  case $1 in
    --user|--site|--memo)
      (( $# >= 2 )) || { print "$usage"; exit 2; }
      set_to[${1#--}]=$2
      shift 2
      ;;
    *) print "$usage"; exit 2 ;;
  esac
done
(( ${#set_to} )) || { print "$usage"; exit 2; }

old_svc=$(osascript -l JavaScript "$dir/kc.js" svc "$name" 2> /dev/null) || { print "없음: keyring/$name"; exit 44; }
old_user=$(osascript -l JavaScript "$dir/kc.js" get "$name" user)
old_site=$(osascript -l JavaScript "$dir/kc.js" get "$name" site)
old_memo=$(osascript -l JavaScript "$dir/kc.js" get "$name" memo)
user=${set_to[user]-$old_user}
site=${set_to[site]-$old_site}
memo=${set_to[memo]-$old_memo}
title=keyring/$name

if [[ "$user$site$memo" == *[$'\r\n']* ]]; then
  print "사용자 이름 · 웹사이트 · 메모에는 줄바꿈을 넣을 수 없음"
  exit 1
fi
[[ -n $user ]] || { print "사용자 이름은 비울 수 없음"; exit 1; }
# save.sh 와 같은 한도(Windows 자격 증명과 맞춤)
memo_len=$(print -rn -- "$memo" | LC_ALL=en_US.UTF-8 wc -m | tr -d ' ')
(( memo_len <= 256 )) || { print "메모가 256자를 넘어 고치지 않음 (${memo_len}자)"; exit 1; }
(( $(print -rn -- "$site" | wc -c) <= 256 )) || { print "웹사이트가 256바이트를 넘어 고치지 않음"; exit 1; }

changed=()
[[ $user != "$old_user" ]] && changed+=('사용자 이름')
[[ $site != "$old_site" ]] && changed+=(웹사이트)
[[ $memo != "$old_memo" ]] && changed+=(메모)
if (( ! ${#changed} )) && [[ $old_svc == "$title" ]]; then
  print "바뀐 칸 없음: $title"
  exit 0
fi

ks_pw_read "$old_svc" "$old_user"
rc=$?
# 잠김 · 변조 문구는 keyring 이 표준 오류로 냈다
(( rc == 6 )) && exit 6
(( rc == 0 )) || { print "암호를 읽지 못해 고치지 않음: $old_svc"; exit 1; }
# ks_pw_write 는 저장한 값을 다시 읽어 같을 때만 성공. 그 뒤에만 예전 계정 · 예전 접두어 항목을 지움
ks_pw_write "$title" "$user" "$site" "$memo" "$REPLY"
rc=$?
pw_len=${#REPLY}
unset REPLY
if (( rc == 6 )); then
  exit 6
elif (( rc == 2 )); then
  print "고치지 못함: 명령 줄이 너무 김 (사용자 이름 · 웹사이트 · 메모를 줄임)"
  exit 1
elif (( rc != 0 )); then
  print "고치지 못함, 기존 항목 유지"
  exit 1
fi
# 사용자 이름을 바꾸면 add -U 가 새 항목을 만들므로 예전 계정 항목을 지워 이름당 항목 하나를 유지
if [[ $old_svc == "$title" && $old_user != "$user" ]]; then
  security delete-generic-password -a "$old_user" -s "$title" ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} > /dev/null 2>&1
fi
# 예전 접두어에 남은 같은 이름은 지움 (keyring/ 로 옮겨짐)
for old in aisecrets env; do
  ks_pw_delete "$old/$name" > /dev/null 2>&1
done

(( ${#changed} )) && print "고친 칸: ${(j: · :)changed}"
[[ $old_svc != "$title" ]] && print "옮김: $old_svc -> $title"
print -r -- "제목: $title"
print -r -- "사용자 이름: $user"
print -r -- "웹사이트: $site"
print -r -- "메모: $memo"
print "암호 길이: $pw_len (그대로)"
ks_autosync
