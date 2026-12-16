# 키체인 항목의 암호(값) 읽기 · 쓰기 · 지우기 (macOS). with-keyring.sh · save.sh · edit.sh · migrate.sh · rename.sh · delete.sh 가 source 한다
#   쓰기: security -i 명령 줄에 -X <hex> 로 넘긴다. 값이 프로세스 인자에 드러나지 않고, " \ 줄바꿈 한글도 그대로 저장된다
#   읽기: -w 는 출력할 수 없는 문자(" \ 줄바꿈 한글 등)가 든 값을 hex 로 내보내 평문과 구분되지 않으므로 -g 출력을 읽는다
#         password: "평문"   또는   password: 0x<HEX>  "..."
#   나눠 저장: security -i 는 한 줄을 약 4KB 까지만 받으므로 값을 KS_PW_CHUNK 바이트씩 <서비스> · <서비스>~2 · ~3 … 에 나눠 담는다
#         조각이 KS_PW_CHUNK 바이트로 꽉 찼을 때만 다음 조각을 찾는다. 저장할 때 남은 예전 조각은 먼저 지운다
#   시험용 환경 변수 KS_KEYCHAIN: 기본 키체인 대신 쓸 키체인 파일
typeset -gi KS_PW_CHUNK=1200
# security -i 한 줄 최대 길이(실측 약 4,096바이트)보다 조금 작게
typeset -gi KS_PW_LINE_MAX=4000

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
ks_pw_read() {
  local svc=$1 acct=${2:-} text= hex= _ks_t _ks_v
  local -i i=2 n mixed=0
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
ks_pw_write() {
  local svc=$1 acct=$2 site=$3 memo=$4 hex cmd kc= REPLY line qa qs
  local -a cmds
  local -i size=$(( KS_PW_CHUNK * 2 )) off i=2
  [[ "$svc$acct$site$memo" == *[$'\r\n']* ]] && return 3
  [[ -n ${KS_KEYCHAIN:-} ]] && kc=" $(ks_q "$KS_KEYCHAIN")"
  hex=$(print -rn -- "$5" | xxd -p | tr -d '\n')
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
  unset cmds line
  ks_pw_read "$svc" "$acct" && [[ $REPLY == "$5" ]]
}
