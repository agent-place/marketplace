#!/bin/zsh
# 키체인 keyring/<NAME> 항목(나눠 저장한 조각 포함)을 지운다. 예전 접두어(aisecrets/ · env/)에 남은 같은 이름도 함께 지운다.
# 자동 동기화를 켰으면 삭제를 다른 PC 에도 전파한다
# 사용: delete.sh NAME   (접두어 없이 이름만). 항목이 없으면 종료 코드 44
set -u
dir=${0:A:h}
source "$dir/autosync.zsh"
source "$dir/pw.zsh"
name=${1:?NAME 필요}
osascript -l JavaScript "$dir/kc.js" svc "$name" > /dev/null 2>&1 || { print "없음: keyring/$name"; exit 44; }
for svc in "keyring/$name" "aisecrets/$name" "env/$name"; do
  while security find-generic-password -s "$svc" ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} > /dev/null 2>&1; do
    security delete-generic-password -s "$svc" ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} > /dev/null 2>&1 || break
    print "삭제됨: $svc"
  done
  # 나눠 저장한 조각(<서비스>~2 …)
  ks_pw_delete_parts "$svc"
done
ks_autosync
