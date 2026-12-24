#!/bin/zsh
# 키체인 keyring/<OLD> 항목의 이름만 keyring/<NEW> 로 바꾼다. 사용자 이름 · 웹사이트 · 메모 · 암호는 그대로 옮긴다.
# OLD 가 아직 예전 접두어(aisecrets/ · env/)에 있으면 그 항목을 keyring/<NEW> 로 옮긴다
# 사용: rename.sh OLD NEW   (접두어 없이 이름만)
# 새 이름이 이미 있으면 멈춘다. 새 항목 저장을 확인한 뒤에만 기존 항목을 지운다
# 잠금(Touch ID)을 쓰고 잠금 해제를 받지 못하면 바꾸지 않고 종료 코드 6
set -u
dir=${0:A:h}
source "$dir/autosync.zsh"
source "$dir/pw.zsh"
old=${1:?OLD 이름 필요}
new=${2:?NEW 이름 필요}

[[ $new =~ '^[A-Z0-9_]+$' ]] || { print "이름 규칙에 맞지 않음: $new"; exit 1; }
osascript -l JavaScript "$dir/kc.js" svc "$new" > /dev/null 2>&1 && { print "이미 있음: $new"; exit 1; }
old_svc=$(osascript -l JavaScript "$dir/kc.js" svc "$old") || { print "없음: $old"; exit 1; }
user=$(osascript -l JavaScript "$dir/kc.js" get "$old" user)
site=$(osascript -l JavaScript "$dir/kc.js" get "$old" site)
memo=$(osascript -l JavaScript "$dir/kc.js" get "$old" memo)
ks_pw_read "$old_svc" "$user"
rc=$?
# 잠김 · 변조 문구는 keyring 이 표준 오류로 냈다
(( rc == 6 )) && exit 6
(( rc == 0 )) || { print "읽기 실패: $old"; exit 1; }

new_svc=keyring/$new
# ks_pw_write 는 저장한 값을 다시 읽어 같을 때만 성공. 그 뒤에만 기존 항목(나눠 저장한 조각 포함)을 지움
ks_pw_write "$new_svc" "$user" "$site" "$memo" "$REPLY"
rc=$?
if (( rc != 0 )); then
  unset REPLY
  (( rc == 6 )) && exit 6
  print "새 이름 저장 실패, 기존 항목 유지"
  exit 1
fi
unset REPLY
security delete-generic-password -a "$user" -s "$old_svc" ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} > /dev/null 2>&1
ks_pw_delete_parts "$old_svc"
print "변경됨: $old_svc -> $new_svc (사용자 이름 $user)"
ks_autosync
