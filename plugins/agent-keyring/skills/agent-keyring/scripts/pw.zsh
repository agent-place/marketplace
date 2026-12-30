# 키체인 항목의 암호(값) 읽기 · 쓰기 · 지우기 (macOS). with-keyring.sh · save.sh · edit.sh · migrate.sh · rename.sh · delete.sh 가 source 한다
#   쓰기: security -i 명령 줄에 -X <hex> 로 넘긴다. 값이 프로세스 인자에 드러나지 않고, " \ 줄바꿈 한글도 그대로 저장된다
#   읽기: -w 는 출력할 수 없는 문자(" \ 줄바꿈 한글 등)가 든 값을 hex 로 내보내 평문과 구분되지 않으므로 -g 출력을 읽는다
#         password: "평문"   또는   password: 0x<HEX>  "..."
#   나눠 저장: security -i 는 한 줄을 약 4KB 까지만 받으므로 값을 KS_PW_CHUNK 바이트씩 <서비스> · <서비스>~2 · ~3 … 에 나눠 담는다
#         조각이 KS_PW_CHUNK 바이트로 꽉 찼을 때만 다음 조각을 찾는다. 저장할 때 남은 예전 조각은 먼저 지운다
#   잠금(Touch ID): keyring/KS_LOCK 항목이 있으면 값은 ks1: 로 봉인돼 있다. 읽을 때 mac/AgentKeyring.app/Contents/MacOS/keyring open 으로 열고, 쓸 때 seal 로 봉인한다.
#         KS_LOCK 이 없으면 keyring 을 실행하지 않고 ks1: 로 시작하는 값도 그대로 돌려준다. 값은 표준 입력 · 출력(파이프)으로만 주고받는다
#         종료 코드: 6 잠금 해제를 받지 못함, 3 변조, 5 항목은 있지만 열지 못함(ks_pw_read, 예: 다른 Mac 에서 옮겨 온 잠금 설정). 잠김 · 변조 · 열기 실패 문구는 keyring 이 표준 오류로 낸다
#   시험용 환경 변수 KS_KEYCHAIN: 기본 키체인 대신 쓸 키체인 파일
#   KS_NO_PROMPT=1: 잠겨 있어도 Touch ID 창을 띄우지 않고 종료 코드 6(자동 받기 · 자동 동기화가 시작한 동기화)
typeset -gi KS_PW_CHUNK=1200
# security -i 한 줄 최대 길이(실측 약 4,096바이트)보다 조금 작게
typeset -gi KS_PW_LINE_MAX=4000
# 잠금 상주 프로그램 클라이언트(이 파일 옆의 mac/AgentKeyring.app/Contents/MacOS/keyring). 경로는 환경 변수로 바꾸지 않는다
typeset -g _ks_agent=${${(%):-%x}:A:h}/mac/AgentKeyring.app/Contents/MacOS/keyring
# ks_lock_on 결과(빈 값 = 아직 확인 안 함). 한 프로세스에서 한 번만 확인한다
typeset -g _ks_lock=

# ks_lock_on : 잠금을 쓰면(keyring/KS_LOCK 항목이 있으면) 종료 코드 0. 값은 읽지 않는다(속성만)
ks_lock_on() {
  if [[ -z $_ks_lock ]]; then
    if security find-generic-password -s keyring/KS_LOCK ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} > /dev/null 2>&1; then
      _ks_lock=1
    else
      _ks_lock=0
    fi
  fi
  (( _ks_lock ))
}

# ks_hold_on : 임시 잠금(사용 차단)이 걸려 있으면 종료 코드 0. 잠금을 쓰지 않을 때 lock.sh lock 이 거는 설정 폴더의 hold.json(값은 암호화하지 않음)
ks_hold_on() {
  [[ -e ${KS_CONF_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/agent-keyring}/hold.json ]]
}

# ks_hold_guard : 임시 잠금이 걸려 있으면 승인(Touch ID)을 받아 푼다(keyring hold-release, KS_NO_PROMPT=1 이면 창 없이 6).
#   종료 코드 0 풀림 · 걸려 있지 않음 · 잠금을 씀(잠금이 대신함), 6 받지 못함(문구는 keyring 이 표준 오류로 냄)
ks_hold_guard() {
  ks_hold_on || return 0
  ks_lock_on && return 0
  "$_ks_agent" hold-release ${KS_NO_PROMPT:+--no-prompt} > /dev/null || return 6
}

# ks_lock_state : 잠금 상태 off | locked | open 을 출력한다(keyring status, 창 없음). 잠금을 쓰지 않아도 임시 잠금이 걸려 있으면 locked
ks_lock_state() {
  ks_lock_on || { if ks_hold_on; then print locked; else print off; fi; return 0; }
  local st
  st=$("$_ks_agent" status 2> /dev/null)
  if [[ $st =~ '"state" *: *"open"' ]]; then
    print open
  else
    print locked
  fi
}

# ks_lock_unlock : 잠금을 쓰고 잠겨 있으면 잠금 해제(Touch ID)를 받는다. 종료 코드 0 열림(또는 잠금 안 씀), 6 받지 못함, 1 그 밖의 실패
ks_lock_unlock() {
  [[ $(ks_lock_state) == locked ]] || return 0
  "$_ks_agent" unlock > /dev/null
  local rc=$?
  (( rc == 0 || rc == 6 )) && return $rc
  return 1
}

# _ks_lock_name 서비스 : 봉인에 묶는 이름(접두어 keyring/ · aisecrets/ · env/ 를 뗀 이름)
_ks_lock_name() {
  print -rn -- "${1#(keyring|aisecrets|env)/}"
}

# _ks_attr 속성-출력 키 : security find-generic-password 출력에서 속성 하나(acct · gena …). 평문 · hex 두 형식을 읽는다. 없으면 빈 문자열
_ks_attr() {
  local pat="\"$2\"<blob>=" line
  local -a m
  m=("${(@M)${(@f)1}:#*$pat*}")
  line=${m[1]:-}
  line=${line#*$pat}
  case $line in
    0x*) line=${line#0x}; print -rn -- "${line%%[[:space:]]*}" | xxd -r -p ;;
    \"*) line=${line#\"}; print -rn -- "${line%\"}" ;;
  esac
}

# _ks_pw_open 서비스 계정 : REPLY 의 ks1: 값을 keyring open 으로 열어 REPLY 에 넣는다. 사용자 · 사이트는 키체인 항목의 acct · gena 속성
#   종료 코드: 0, 6 잠김, 3 변조, 1 항목 속성을 읽지 못함(없음), 5 항목은 있지만 열지 못함(keyring 이 이유를 표준 오류로 냄). 실패하면 REPLY 는 비움
_ks_pw_open() {
  local svc=$1 acct=$2 attrs user site out
  local -i rc
  local -a np
  [[ ${KS_NO_PROMPT:-} == 1 ]] && np=(--no-prompt)
  attrs=$(security find-generic-password ${acct:+-a} ${acct:+"$acct"} -s "$svc" ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} 2> /dev/null) || { REPLY=; return 1; }
  user=$(_ks_attr "$attrs" acct)
  [[ -n $user ]] || user=$acct
  site=$(_ks_attr "$attrs" gena)
  # 명령 치환이 끝 줄바꿈을 지우지 않게 x 를 붙였다 뗀다
  out=$(print -rn -- "$REPLY" | "$_ks_agent" open "$(_ks_lock_name "$svc")" "$user" "$site" $np; rc=$?; print -n x; exit $rc)
  rc=$?
  if (( rc != 0 )); then
    REPLY=
    unset out
    (( rc == 6 || rc == 3 )) && return $rc
    return 5
  fi
  REPLY=${out%x}
  unset out
}

# 조각 하나를 읽어 호출한 함수의 _ks_t(text | hex) · _ks_v(평문 또는 hex) 에 넣는다. 없으면 종료 코드 1
_ks_pw_part() {
  local out line
  local -a lines
  out=$(security find-generic-password ${2:+-a} ${2:+"$2"} -s "$1" -g ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} 2>&1 > /dev/null) || return 1
  # 줄이 하나뿐이어도 배열로 받아야 [1] 이 첫 글자가 아니라 첫 줄이 됨
  lines=("${(@M)${(@f)out}:#password:*}")
  line=${lines[1]:-}
  unset out lines
  case $line in
    'password: 0x'*)
      _ks_t=hex
      line=${line#password: 0x}
      _ks_v=${line%%[[:space:]]*}
      ;;
    'password: "'*)
      _ks_t=text
      line=${line#password: \"}
      _ks_v=${line%\"}
      ;;
    *)
      _ks_t=text
      _ks_v=
      ;;
  esac
}

# ks_pw_read 서비스 [계정] : 값을 REPLY 에 넣는다. 항목이 없으면 종료 코드 1
#   잠금을 쓰고 값이 ks1: 이면 열어서 넣는다. 잠금 해제를 받지 못하면 종료 코드 6, 변조면 3, 그 밖에 열지 못하면 5(이유는 keyring 이 표준 오류로 냄)
ks_pw_read() {
  local svc=$1 acct=${2:-} text= hex= _ks_t _ks_v
  local -i i=2 n mixed=0
  # 임시 잠금(사용 차단)이면 승인을 받은 뒤에만 읽는다
  ks_hold_guard || return 6
  _ks_pw_part "$svc" "$acct" || return 1
  while true; do
    if [[ $_ks_t == hex ]]; then
      n=$(( ${#_ks_v} / 2 ))
      (( mixed )) || hex=$(print -rn -- "$text" | xxd -p | tr -d '\n')
      mixed=1
      hex+=$_ks_v
    elif (( mixed )); then
      n=${#_ks_v}
      hex+=$(print -rn -- "$_ks_v" | xxd -p | tr -d '\n')
    else
      n=${#_ks_v}
      text+=$_ks_v
    fi
    (( n == KS_PW_CHUNK )) || break
    _ks_pw_part "$svc~$i" "$acct" || break
    (( i++ ))
  done
  if (( mixed )); then
    # 명령 치환이 끝 줄바꿈을 지우지 않게 x 를 붙였다 뗀다
    REPLY=$(print -rn -- "$hex" | xxd -r -p; print -n x)
    REPLY=${REPLY%x}
  else
    REPLY=$text
  fi
  unset text hex
  if [[ $REPLY == ks1:* ]] && ks_lock_on; then
    _ks_pw_open "$svc" "$acct" || return $?
  fi
  return 0
}

# ks_pw_delete_parts 서비스 : <서비스>~2 · ~3 … 조각을 모두 지운다
ks_pw_delete_parts() {
  local -i i=2
  while security find-generic-password -s "$1~$i" ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} > /dev/null 2>&1; do
    while security delete-generic-password -s "$1~$i" ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} > /dev/null 2>&1; do :; done
    (( i++ ))
  done
}

# ks_pw_delete 서비스 : 그 서비스의 모든 계정 항목과 조각을 지운다. 하나라도 지웠으면 종료 코드 0
ks_pw_delete() {
  local -i any=1
  while security delete-generic-password -s "$1" ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} > /dev/null 2>&1; do any=0; done
  ks_pw_delete_parts "$1"
  return $any
}

# ks_q 문자열 : security -i 명령 줄에 넣을 큰따옴표 값. security 는 큰따옴표 안의 \x 를 x 로 읽으므로 \ 와 " 앞에 \ 를 붙인다
ks_q() {
  local v=${1//\\/\\\\}
  v=${v//\"/\\\"}
  print -rn -- "\"$v\""
}

# ks_acct 서비스 : 그 항목의 사용자 이름(계정). 없으면 종료 코드 1
#   security 는 \ · 한글 등 출력할 수 없는 문자가 든 속성을 0x<HEX>  "..." 로 출력하므로 평문 · hex 두 형식을 모두 읽는다
ks_acct() {
  local line
  line=$(security find-generic-password -s "$1" ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} 2>/dev/null | grep -m1 '^ *"acct"<blob>=') || return 1
  line=${line#*\"acct\"<blob>=}
  case $line in
    0x*) line=${line#0x}; print -rn -- "${line%%[[:space:]]*}" | xxd -r -p ;;
    \"*) line=${line#\"}; print -rn -- "${line%\"}" ;;
  esac
}

# ks_pw_write 서비스 계정 웹사이트 메모 값 : 저장한 뒤 다시 읽어 같은 값이면 종료 코드 0
#   계정 · 웹사이트 · 메모는 ks_q 로 감싸 " \ 도 그대로 저장한다. security -i 는 한 줄씩 읽으므로 줄바꿈이 있으면 쓰지 않고 종료 코드 3
#   security -i 는 긴 줄을 잘라 실행하므로(값 · 키체인 경로가 잘린 채 저장됨) 줄마다 길이를 먼저 확인하고, 넘으면 아무것도 쓰지 않고 종료 코드 2
#   잠금을 쓰면(KS_LOCK 자신은 빼고) 값을 keyring seal 로 봉인해 쓰고(잠금 제외 항목은 평문 그대로), 다시 읽을 때 연 값으로 비교한다. 봉인하지 못하면 아무것도 쓰지 않고 종료 코드 6(잠김) · 1
ks_pw_write() {
  local svc=$1 acct=$2 site=$3 memo=$4 hex cmd kc= REPLY line qa qs sealed=
  local -a cmds np
  local -i size=$(( KS_PW_CHUNK * 2 )) off i=2 rc
  [[ "$svc$acct$site$memo" == *[$'\r\n']* ]] && return 3
  [[ -n ${KS_KEYCHAIN:-} ]] && kc=" $(ks_q "$KS_KEYCHAIN")"
  if [[ $svc != keyring/KS_LOCK ]] && ks_lock_on; then
    [[ ${KS_NO_PROMPT:-} == 1 ]] && np=(--no-prompt)
    # 명령 치환이 끝 줄바꿈을 지우지 않게 x 를 붙였다 뗀다(잠금 제외 항목은 평문이 그대로 돌아옴)
    sealed=$(print -rn -- "$5" | "$_ks_agent" seal "$(_ks_lock_name "$svc")" "$acct" "$site" $np; rc=$?; print -n x; exit $rc)
    rc=$?
    sealed=${sealed%x}
    # 잠금 제외 항목이면 상주 프로그램이 평문을 그대로 돌려준다(그 밖에는 ks1:)
    if (( rc != 0 )) || { [[ $sealed != ks1:* ]] && [[ $sealed != "$5" ]]; }; then
      (( rc == 6 )) && return 6
      return 1
    fi
    hex=$(print -rn -- "$sealed" | xxd -p | tr -d '\n')
  else
    hex=$(print -rn -- "$5" | xxd -p | tr -d '\n')
  fi
  qa=$(ks_q "$acct")
  cmd="add-generic-password -U -a $qa -s $(ks_q "$svc") -l $(ks_q "$svc")"
  # 빈 웹사이트 · 메모도 넘긴다. 빼면 add -U 가 이미 있는 항목의 예전 값을 그대로 둔다
  cmd+=" -G $(ks_q "$site") -j $(ks_q "$memo")"
  cmds=("$cmd -X \"${hex[1,size]}\"$kc")
  for (( off = size + 1; off <= ${#hex}; off += size, i++ )); do
    qs=$(ks_q "$svc~$i")
    cmds+=("add-generic-password -U -a $qa -s $qs -l $qs -X \"${hex[off,off+size-1]}\"$kc")
  done
  unset hex cmd
  for line in $cmds; do
    (( $(print -rn -- "$line" | wc -c) <= KS_PW_LINE_MAX )) || { unset cmds line; return 2; }
  done
  ks_pw_delete_parts "$svc"
  for line in $cmds; do
    print -r -- "$line" | security -i > /dev/null 2>&1
  done
  unset cmds line sealed
  ks_pw_read "$svc" "$acct"
  rc=$?
  (( rc == 6 )) && return 6
  (( rc == 0 )) && [[ $REPLY == "$5" ]]
}
