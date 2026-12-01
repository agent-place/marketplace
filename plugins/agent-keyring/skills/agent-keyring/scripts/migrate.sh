#!/bin/zsh
# 예전 접두어 aisecrets/<NAME> (1.3.0) · env/<NAME> (1.2.0 이하) 항목을 keyring/<NAME> 으로 옮긴다. 사용자 이름 · 웹사이트 · 메모 · 암호는 그대로 옮긴다.
#   - keyring/<NAME> 이 없으면: 새로 저장하고, 저장을 확인한 뒤에만 예전 항목을 지움
#   - keyring/<NAME> 이 이미 있고 값이 같으면: 예전 항목만 지움
#   - keyring/<NAME> 이 이미 있고 값이 다르면: 건드리지 않고 알림(사용자가 고름)
# 사용: migrate.sh [--dry-run]   (--dry-run 이면 옮길 대상만 보임)
# 출력: 항목별 처리 결과. 암호는 출력하지 않는다. 옮기지 못한 항목이 있으면 종료 코드 1
set -u
dir=${0:A:h}
source "$dir/autosync.zsh"
dry=false
[[ ${1:-} == --dry-run ]] && dry=true

# 한 서비스의 속성 하나 (acct · gena · icmt). 없으면 빈 문자열
attr() {
  security find-generic-password -a "$1" -s "$2" 2>/dev/null | osascript -l JavaScript -e '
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
for row in $rows; do
  name=${row%%$'\t'*}
  old=${row#*$'\t'}
  new=keyring/$name
  user=$(security find-generic-password -s "$old" 2>/dev/null | sed -n 's/^ *"acct"<blob>="\(.*\)"$/\1/p')
  if [[ -z $user ]]; then
    print "건너뜀: $old (사용자 이름을 읽지 못함)"; failed=1; continue
  fi
  if $dry; then
    print "옮길 대상: $old -> $new (사용자 이름 $user)"; continue
  fi
  site=$(attr "$user" "$old" gena)
  memo=$(attr "$user" "$old" icmt)
  pw=$(security find-generic-password -a "$user" -s "$old" -w 2>/dev/null) || { print "건너뜀: $old (암호를 읽지 못함)"; failed=1; continue; }
  if security find-generic-password -s "$new" > /dev/null 2>&1; then
    # 이미 있으면 값이 같을 때만 예전 항목을 지움
    nuser=$(security find-generic-password -s "$new" 2>/dev/null | sed -n 's/^ *"acct"<blob>="\(.*\)"$/\1/p')
    npw=$(security find-generic-password -a "$nuser" -s "$new" -w 2>/dev/null)
    if [[ $nuser == "$user" && $npw == "$pw" && $(attr "$nuser" "$new" gena) == "$site" && $(attr "$nuser" "$new" icmt) == "$memo" ]]; then
      security delete-generic-password -a "$user" -s "$old" > /dev/null 2>&1
      print "정리: $new 가 이미 같은 값이라 $old 만 지움"
    else
      print "건너뜀: $new 가 이미 있고 값이 다름. 둘 중 무엇을 남길지 정한 뒤 다시 실행"; failed=1
    fi
    unset pw npw
    continue
  fi
  if [[ "$user$site$memo$pw" == *[\"\\]* ]]; then
    unset pw
    print "건너뜀: $old (\" 또는 \\ 가 있어 옮기지 못함. 키체인 접근 앱에서 직접 옮김)"; failed=1; continue
  fi
  cmd="add-generic-password -a \"$user\" -s \"$new\" -l \"$new\""
  [[ -n $site ]] && cmd+=" -G \"$site\""
  [[ -n $memo ]] && cmd+=" -j \"$memo\""
  print -r -- "$cmd -w \"$pw\"" | security -i > /dev/null
  saved=$(security find-generic-password -a "$user" -s "$new" -w 2>/dev/null)
  if [[ -n $saved && $saved == "$pw" ]]; then
    security delete-generic-password -a "$user" -s "$old" > /dev/null 2>&1
    print "옮김: $old -> $new"
    moved=$((moved + 1))
  else
    print "실패: $new 저장을 확인하지 못해 $old 유지"; failed=1
  fi
  unset pw saved cmd
done
$dry || { (( moved > 0 )) && ks_autosync; }
exit $failed
