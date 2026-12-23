#!/bin/zsh
# 예전 접두어 aisecrets/<NAME> (1.3.0) · env/<NAME> (1.2.0 이하) 항목을 keyring/<NAME> 으로 옮긴다. 사용자 이름 · 웹사이트 · 메모 · 암호는 그대로 옮긴다.
#   - keyring/<NAME> 이 없으면: 새로 저장하고, 저장을 확인한 뒤에만 예전 항목을 지움
#   - keyring/<NAME> 이 이미 있고 값이 같으면: 예전 항목만 지움
#   - keyring/<NAME> 이 이미 있고 값이 다르면: 건드리지 않고 알림(사용자가 고름)
# 사용: migrate.sh [--dry-run]   (--dry-run 이면 옮길 대상만 보임)
# 출력: 항목별 처리 결과. 암호는 출력하지 않는다. 옮기지 못한 항목이 있으면 종료 코드 1
# 잠금(Touch ID)을 쓰고 잠금 해제를 받지 못하면 그 자리에서 멈추고 종료 코드 6(옮긴 항목은 자동 동기화)
set -u
dir=${0:A:h}
source "$dir/autosync.zsh"
source "$dir/pw.zsh"
dry=false
[[ ${1:-} == --dry-run ]] && dry=true

# 한 서비스의 속성 하나 (acct · gena · icmt). 없으면 빈 문자열
attr() {
  security find-generic-password -a "$1" -s "$2" ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} 2>/dev/null | osascript -l JavaScript -e '
    function run(a) {
      ObjC.import("Foundation");
      const d = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
      const t = $.NSString.alloc.initWithDataEncoding(d, $.NSUTF8StringEncoding).js;
      const m = t.match(new RegExp("^\\s*\"" + a[0] + "\"<blob>=(?:0x([0-9A-Fa-f]+)\\s.*|\"(.*)\"|<NULL>)\\s*$", "m"));
      if (!m) return "";
      if (m[1]) { try { return decodeURIComponent(m[1].replace(/(..)/g, "%$1")); } catch (e) { return ""; } }
      return m[2] || "";
    }' "$3" 2>/dev/null
}

# kc.js legacy: 이름<TAB>예전 서비스 이름 (같은 이름이 여러 접두어에 있으면 우선 접두어 하나만)
rows=("${(@f)$(osascript -l JavaScript "$dir/kc.js" legacy)}")
rows=(${rows:#})
if (( ${#rows} == 0 )); then
  print '옮길 예전 접두어 항목 없음'
  exit 0
fi
failed=0
moved=0
locked=0
for row in $rows; do
  name=${row%%$'\t'*}
  old=${row#*$'\t'}
  new=keyring/$name
  user=$(ks_acct "$old")
  if [[ -z $user ]]; then
    print "건너뜀: $old (사용자 이름을 읽지 못함)"; failed=1; continue
  fi
  if $dry; then
    print "옮길 대상: $old -> $new (사용자 이름 $user)"; continue
  fi
  site=$(attr "$user" "$old" gena)
  memo=$(attr "$user" "$old" icmt)
  ks_pw_read "$old" "$user"
  rc=$?
  # 잠김 문구는 ksagent 가 표준 오류로 냈다. 남은 항목도 열 수 없으므로 멈춘다
  (( rc == 6 )) && { locked=1; break; }
  (( rc == 0 )) || { print "건너뜀: $old (암호를 읽지 못함)"; failed=1; continue; }
  pw=$REPLY
  if security find-generic-password -s "$new" ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} > /dev/null 2>&1; then
    # 이미 있으면 값이 같을 때만 예전 항목을 지움
    nuser=$(ks_acct "$new")
    npw=
    ks_pw_read "$new" "$nuser" && npw=$REPLY
    (( $? == 6 )) && { unset pw REPLY; locked=1; break; }
    if [[ $nuser == "$user" && $npw == "$pw" && $(attr "$nuser" "$new" gena) == "$site" && $(attr "$nuser" "$new" icmt) == "$memo" ]]; then
      security delete-generic-password -a "$user" -s "$old" ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} > /dev/null 2>&1
      print "정리: $new 가 이미 같은 값이라 $old 만 지움"
    else
      print "건너뜀: $new 가 이미 있고 값이 다름. 둘 중 무엇을 남길지 정한 뒤 다시 실행"; failed=1
    fi
    unset pw npw REPLY
    continue
  fi
  if [[ "$user$site$memo" == *[$'\r\n']* ]]; then
    unset pw REPLY
    print "건너뜀: $old (사용자 이름 · 웹사이트 · 메모에 줄바꿈이 있어 옮기지 못함. 키체인 접근 앱에서 직접 옮김)"; failed=1; continue
  fi
  # ks_pw_write 는 저장한 값을 다시 읽어 같을 때만 성공
  ks_pw_write "$new" "$user" "$site" "$memo" "$pw"
  rc=$?
  if (( rc == 0 )); then
    security delete-generic-password -a "$user" -s "$old" ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} > /dev/null 2>&1
    print "옮김: $old -> $new"
    moved=$((moved + 1))
  elif (( rc == 6 )); then
    unset pw REPLY
    locked=1
    break
  else
    print "실패: $new 저장을 확인하지 못해 $old 유지"; failed=1
  fi
  unset pw REPLY
done
$dry || { (( moved > 0 )) && ks_autosync; }
(( locked )) && exit 6
exit $failed
