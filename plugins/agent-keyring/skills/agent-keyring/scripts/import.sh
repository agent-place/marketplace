#!/bin/zsh
# 평문 파일에 적힌 비밀 값을 Bitwarden 금고 keyring 폴더의 keyring/<NAME> 항목으로 옮긴다 (macOS). 값은 출력하지 않는다. 옮기기(apply)는 온라인에서만 된다
#   대상: .env(.env.*) · ~/.netrc · ~/.pgpass · ~/.aws/credentials · ~/.git-credentials. 종류는 파일 이름으로 가른다
# 사용:
#   import.sh [--file 파일]... scan
#       옮길 수 있는 값의 목록. 번호 · 제안 이름 · 사용자 이름 · 웹사이트 · 출처 · 값 길이 · 상태(새 항목 | 이미 있음)를 탭으로 구분
#       --file 이 없으면 현재 폴더의 .env · .env.*(예시 파일 제외)와 홈 폴더의 위 파일 중 있는 것을 읽는다
#   import.sh [--file 파일]... apply [--remove-source (--backup | --no-backup)] 번호[=이름] ...
#       고른 번호를 옮긴다. =이름 으로 제안 이름을 바꾼다. 같은 이름의 항목이 이미 있으면 건너뛴다
#       --remove-source: 옮긴 값을 원본 파일에서 지운다(.env 는 그 줄을 주석으로 바꿈). 백업 여부(--backup · --no-backup)를 꼭 정한다
# 종료 코드: 0 성공, 1 하나라도 실패 · 건너뜀, 2 사용법 오류
# windows/import.ps1 과 같은 규칙
set -u
dir=${0:A:h}
: ${USER:=$(id -un)}

files=()
while [[ ${1:-} == --file ]]; do
  [[ -n ${2:-} ]] || { print '--file 뒤에 파일 경로 필요'; exit 2; }
  files+=("$2"); shift 2
done
cmd=${1:-}
[[ $cmd == scan || $cmd == apply ]] || { print '사용: import.sh [--file 파일]... scan | apply [--remove-source (--backup | --no-backup)] 번호[=이름] ...'; exit 2; }
shift

if (( ${#files} == 0 )); then
  for f in .env(N) .env.*(N); do
    [[ $f == *.(example|sample|template|dist|defaults) ]] && continue
    files+=("${f:A}")
  done
  for f in ~/.netrc ~/.pgpass ~/.aws/credentials ~/.git-credentials; do [[ -f $f ]] && files+=("$f"); done
fi

# 후보: 이름 · 사용자 이름 · 웹사이트 · 메모 · 값 · 파일 · 줄 번호 · 원본에서 지우는 방법(comment · delete · netrc) · .env 변수 이름
c_name=(); c_user=(); c_site=(); c_memo=(); c_val=(); c_file=(); c_line=(); c_rm=(); c_key=()

# 이름 규칙(영문 대문자 · 숫자 · _)에 맞게 바꿈. 내부용 KS_ 로 시작하면 앞에 IMPORTED_ 를 붙임
ks_import_name() {
  local v=${(U)1}
  v=${v//\*/ANY}
  v=${v//[^A-Z0-9_]/_}
  while [[ $v == *__* ]]; do v=${v//__/_}; done
  while [[ $v == _* ]]; do v=${v#_}; done
  while [[ $v == *_ ]]; do v=${v%_}; done
  [[ -z $v ]] && v=IMPORTED
  [[ $v == KS_* ]] && v=IMPORTED_$v
  print -rn -- "$v"
}

# %XX 를 풀어 씀 (git-credentials · URL 안의 사용자 이름 · 암호)
ks_urldecode() {
  local s=$1 out= pre hx
  while [[ $s == *%[0-9A-Fa-f][0-9A-Fa-f]* ]]; do
    pre=${s%%\%[0-9A-Fa-f][0-9A-Fa-f]*}
    hx=${s:${#pre}+1:2}
    out+=$pre$(printf "\\$(printf %03o $(( 16#$hx )))")
    s=${s:${#pre}+3}
  done
  print -rn -- "$out$s"
}

ks_short_path() { print -rn -- "${1/#$HOME/~}"; }

add_candidate() {  # 이름 사용자 웹사이트 메모 값 파일 줄 지우는방법 [변수이름]
  c_name+=("$1"); c_user+=("$2"); c_site+=("$3"); c_memo+=("${4[1,256]}"); c_val+=("$5"); c_file+=("$6"); c_line+=("$7"); c_rm+=("$8"); c_key+=("${9:-}")
}

parse_env() {
  local f=$1 line key val out ch k base suf u s i=0 j esc closed
  local -A kv kl
  local -a keys
  for line in "${(@f)$(<$f)}"; do
    (( i++ ))
    line=${line%$'\r'}
    [[ $line =~ '^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=[[:space:]]*(.*)$' ]] || continue
    key=$match[2]; val=$match[3]
    case $val in
      \"*)
        out=; esc=0; closed=0
        for (( j = 2; j <= ${#val}; j++ )); do
          ch=${val[j]}
          if (( esc )); then
            case $ch in n) out+=$'\n' ;; r) out+=$'\r' ;; t) out+=$'\t' ;; *) out+=$ch ;; esac
            esc=0
          elif [[ $ch == '\' ]]; then esc=1
          elif [[ $ch == '"' ]]; then closed=1; break
          else out+=$ch; fi
        done
        (( closed )) || continue  # 여러 줄 값은 옮기지 않음
        val=$out ;;
      \'*)
        val=${val#\'}
        [[ $val == *\'* ]] || continue
        val=${val%%\'*} ;;
      *)
        val=${val%%[[:space:]]\#*}
        while [[ $val == *[[:space:]] ]]; do val=${val%[[:space:]]}; done ;;
    esac
    k=${(U)key}
    (( ${+kv[$k]} )) || keys+=("$key")  # 같은 변수가 또 나오면 뒤의 값을 씀
    kv[$k]=$val; kl[$k]=$i
  done
  for key in $keys; do
    k=${(U)key}
    val=$kv[$k]
    [[ -n $val && $val != \$* ]] || continue
    # URL 안에 사용자 이름 · 암호가 든 값 (DATABASE_URL=postgres://user:pw@host/db 등)
    if [[ $val =~ '^([A-Za-z][A-Za-z0-9+.-]*)://([^:/@]+):([^@/]*)@(.+)$' ]]; then
      [[ -n $match[3] ]] || continue
      base=$k
      for suf in _CONNECTION_STRING _URL _URI _DSN; do [[ $base == *$suf ]] && { base=${base%$suf}; break; }; done
      add_candidate "$(ks_import_name "$base")" "$(ks_urldecode "$match[2]")" "$match[1]://${match[4]%%\?*}" \
        "$(ks_short_path "$f") 의 $key 에서 옮김 (URL 의 사용자 이름 · 암호)" "$(ks_urldecode "$match[3]")" "$f" "$kl[$k]" comment "$key"
      continue
    fi
    [[ $k == *(PASS|PWD|SECRET|TOKEN|APIKEY|API_KEY|ACCESS_KEY|PRIVATE_KEY|AUTH|CREDENTIAL)* ]] || continue
    [[ $k == *_(URL|URI|HOST|ENDPOINT|DOMAIN|PATH|FILE|ID|USER|USERNAME|NAME|TYPE|MODE|ENABLED|METHOD|PROVIDER|PORT|TIMEOUT|EXPIRES|EXPIRY|TTL|LENGTH|HEADER|ALGORITHM) ]] && continue
    [[ ${(L)val} == (true|false|yes|no|on|off|none|null) || $val == <-> ]] && continue
    base=$k
    for suf in _ACCESS_TOKEN _AUTH_TOKEN _API_TOKEN _SECRET_KEY _API_KEY _APIKEY _PASSWORD _PASSWD _SECRET _TOKEN _PASS _PWD _KEY; do
      [[ $base == *$suf && $base != $suf ]] && { base=${base%$suf}; break; }
    done
    u=; s=
    for suf in _USER _USERNAME _LOGIN _EMAIL; do [[ -n ${kv[$base$suf]:-} ]] && { u=$kv[$base$suf]; break; }; done
    for suf in _URL _BASE_URL _ENDPOINT _HOST _SERVER _DOMAIN; do
      [[ -n ${kv[$base$suf]:-} && ${kv[$base$suf]} != *://*:*@* ]] && { s=$kv[$base$suf]; break; }
    done
    add_candidate "$(ks_import_name "$base")" "$u" "$s" "$(ks_short_path "$f") 의 $key 에서 옮김" "$val" "$f" "$kl[$k]" comment "$key"
  done
}

parse_netrc() {
  local f=$1 line w i=0 skip=0 n host= user= pw= pwline=0 expect=
  local -a toks tline
  for line in "${(@f)$(<$f)}"; do
    (( i++ ))
    line=${line%$'\r'}
    if (( skip )); then [[ -z ${line//[[:space:]]/} ]] && skip=0; continue; fi
    for w in ${=line}; do
      if [[ $w == macdef ]]; then skip=1; break; fi
      toks+=("$w"); tline+=($i)
    done
  done
  flush_netrc() {
    if [[ -n $pw ]]; then
      local nm
      [[ $host == default ]] && nm=NETRC_DEFAULT || nm=$(ks_import_name "$host")
      add_candidate "$nm" "$user" "$([[ $host == default ]] || print -rn -- "https://$host")" "$(ks_short_path "$f") 의 machine $host 에서 옮김" "$pw" "$f" "$pwline" netrc
    fi
    host= user= pw= pwline=0
  }
  for (( n = 1; n <= ${#toks}; n++ )); do
    w=$toks[n]
    case $expect in
      machine) host=$w; expect=; continue ;;
      login) user=$w; expect=; continue ;;
      password) pw=$w; pwline=$tline[n]; expect=; continue ;;
      account) expect=; continue ;;
    esac
    case $w in
      machine) flush_netrc; expect=machine ;;
      default) flush_netrc; host=default ;;
      login|password|account) expect=$w ;;
    esac
  done
  flush_netrc
}

parse_pgpass() {
  local f=$1 line ch fld i=0 j esc
  local -a fl
  for line in "${(@f)$(<$f)}"; do
    (( i++ ))
    line=${line%$'\r'}
    [[ -z $line || $line == \#* ]] && continue
    fl=(); fld=; esc=0
    for (( j = 1; j <= ${#line}; j++ )); do
      ch=${line[j]}
      if (( esc )); then fld+=$ch; esc=0
      elif [[ $ch == '\' ]]; then esc=1
      elif [[ $ch == : && ${#fl} -lt 4 ]]; then fl+=("$fld"); fld=
      else fld+=$ch; fi
    done
    fl+=("$fld")
    (( ${#fl} == 5 )) && [[ -n $fl[5] ]] || continue
    add_candidate "$(ks_import_name "PG_$fl[1]_$fl[3]")" "$fl[4]" "$([[ $fl[1] == '*' ]] || print -rn -- "postgresql://$fl[1]:$fl[2]/$fl[3]")" \
      "$(ks_short_path "$f") 에서 옮김 (PostgreSQL $fl[1]:$fl[2]/$fl[3])" "$fl[5]" "$f" "$i" delete
  done
}

parse_aws() {
  local f=$1 line i=0 sec= id= secret= sline=0
  flush_aws() {
    [[ -n $secret ]] && add_candidate "$(ks_import_name "AWS_${sec#profile }")" "$id" https://aws.amazon.com \
      "$(ks_short_path "$f") 의 [$sec] 에서 옮김. 사용자 이름은 액세스 키 ID" "$secret" "$f" "$sline" delete
    id= secret= sline=0
  }
  for line in "${(@f)$(<$f)}"; do
    (( i++ ))
    line=${line%$'\r'}
    if [[ $line =~ '^[[:space:]]*\[([^]]+)\][[:space:]]*$' ]]; then flush_aws; sec=$match[1]; continue; fi
    if [[ $line =~ '^[[:space:]]*([A-Za-z_]+)[[:space:]]*=[[:space:]]*(.*[^[:space:]])[[:space:]]*$' ]]; then
      case ${(L)match[1]} in
        aws_access_key_id) id=$match[2] ;;
        aws_secret_access_key) secret=$match[2]; sline=$i ;;
      esac
    fi
  done
  flush_aws
}

parse_gitcred() {
  local f=$1 line i=0 host
  for line in "${(@f)$(<$f)}"; do
    (( i++ ))
    line=${line%$'\r'}
    [[ $line =~ '^([A-Za-z][A-Za-z0-9+.-]*)://([^:/@]*):([^@]*)@([^/]+)(/.*)?$' ]] || continue
    [[ -n $match[3] ]] || continue
    host=$match[4]
    add_candidate "$(ks_import_name "GIT_${host%%:*}")" "$(ks_urldecode "$match[2]")" "$match[1]://$host" \
      "$(ks_short_path "$f") 에서 옮김 (git 자격 증명 $host)" "$(ks_urldecode "$match[3]")" "$f" "$i" delete
  done
}

for f in $files; do
  [[ -r $f ]] || { print "읽을 수 없음: $f"; continue; }
  case ${f:t} in
    .netrc|_netrc) parse_netrc "$f" ;;
    .pgpass|pgpass.conf) parse_pgpass "$f" ;;
    .git-credentials) parse_gitcred "$f" ;;
    credentials) [[ ${f:h:t} == .aws ]] && parse_aws "$f" || parse_env "$f" ;;
    *) parse_env "$f" ;;
  esac
done

# 같은 제안 이름이 여럿이면 뒤에 _2 · _3 … 을 붙임
typeset -A seen
for (( n = 1; n <= ${#c_name}; n++ )); do
  base=$c_name[n]; k=2
  while (( ${+seen[$c_name[n]]} )); do c_name[n]=${base}_$k; (( k++ )); done
  seen[$c_name[n]]=1
done

# Bitwarden 에 이미 있는 이름(로컬 사본). apply 는 먼저 금고를 받아 최신으로 맞춘다
[[ $cmd == apply ]] && { osascript -l JavaScript "$dir/bw.js" pull > /dev/null || { print 'Bitwarden 금고를 받지 못해 옮기지 않음 (오프라인 · 잠금 해제 필요 등)'; unset c_val; exit 1; }; }
typeset -A have
for nm in ${(f)"$(KS_NOTICE=0 osascript -l JavaScript "$dir/kc.js" list 2> /dev/null | cut -f1)"}; do have[$nm]=1; done
exists() { (( ${+have[$1]} )); }

if [[ $cmd == scan ]]; then
  if (( ${#c_name} == 0 )); then print '옮길 값 없음'; unset c_val; exit 0; fi
  print -r -- $'번호\t이름\t사용자 이름\t웹사이트\t출처\t길이\t상태'
  for (( n = 1; n <= ${#c_name}; n++ )); do
    st='새 항목'; exists "$c_name[n]" && st='이미 있음'
    print -r -- "$n"$'\t'"$c_name[n]"$'\t'"${c_user[n]:-$USER}"$'\t'"$c_site[n]"$'\t'"$(ks_short_path "$c_file[n]"):$c_line[n]"$'\t'"${#c_val[n]}"$'\t'"$st"
  done
  unset c_val
  exit 0
fi

# apply
remove=false backup=
sel=()
while (( $# > 0 )); do
  case $1 in
    --remove-source) remove=true ;;
    --backup) backup=yes ;;
    --no-backup) backup=no ;;
    *) sel+=("$1") ;;
  esac
  shift
done
if $remove && [[ -z $backup ]]; then print '--remove-source 는 --backup 또는 --no-backup 을 함께 줌'; unset c_val; exit 2; fi
(( ${#sel} > 0 )) || { print '옮길 번호를 줌 (먼저 scan 으로 확인)'; unset c_val; exit 2; }

failed=0 moved=0
sep=$'\x1f'           # 연관 배열 첨자 안에서는 $'...' 가 풀리지 않아 변수로 씀
typeset -A rm_lines   # "파일<sep>줄" -> 동작(comment:이름:변수 · delete · netrc)
for s in $sel; do
  n=${s%%=*}; nm=
  [[ $s == *=* ]] && nm=${s#*=}
  if [[ $n != <-> ]] || (( n < 1 || n > ${#c_name} )); then print "건너뜀: $s (없는 번호)"; failed=1; continue; fi
  [[ -n $nm ]] || nm=$c_name[n]
  if [[ ! $nm =~ '^[A-Z0-9_]+$' || $nm == KS_* ]]; then print "건너뜀: $n (이름 규칙에 맞지 않음: $nm)"; failed=1; continue; fi
  if exists "$nm"; then print "건너뜀: $n (keyring/$nm 이 이미 있음. 다른 이름으로: $n=새이름)"; failed=1; continue; fi
  site=$c_site[n]
  (( $(print -rn -- "$site" | wc -c) > 256 )) && site=
  if print -rn -- "keyring/$nm"$'\n'"${c_user[n]:-$USER}"$'\n'"$site"$'\n'"$c_memo[n]"$'\n'"$c_val[n]" | osascript -l JavaScript "$dir/bw.js" put > /dev/null; then
    print "옮김: $(ks_short_path "$c_file[n]"):$c_line[n] -> keyring/$nm (길이 ${#c_val[n]})"
    moved=$(( moved + 1 ))
    case $c_rm[n] in
      comment) rm_lines[$c_file[n]$sep$c_line[n]]="comment:$nm:$c_key[n]" ;;
      *) rm_lines[$c_file[n]$sep$c_line[n]]=$c_rm[n] ;;
    esac
  else
    print "실패: $n 저장을 확인하지 못함 (원본 유지)"; failed=1
  fi
done
unset c_val

if $remove && (( ${#rm_lines} > 0 )); then
  typeset -A done_files
  for key in ${(k)rm_lines}; do done_files[${key%%$sep*}]=1; done
  for f in ${(k)done_files}; do
    lines=("${(@f)$(<$f)}")
    for (( i = 1; i <= ${#lines}; i++ )); do
      act=${rm_lines[$f$sep$i]:-}
      [[ -n $act ]] || continue
      cr=; [[ $lines[i] == *$'\r' ]] && cr=$'\r'
      case $act in
        comment:*) a=${act#comment:}; lines[i]="# ${a#*:}: agent-keyring 으로 옮김 (keyring/${a%%:*})$cr" ;;
        delete) lines[i]=$sep ;;
        netrc)
          w=(${=${lines[i]%$'\r'}}); out=()
          for (( j = 1; j <= ${#w}; j++ )); do
            if [[ $w[j] == password ]] && (( j < ${#w} )); then (( j++ )); continue; fi
            out+=("$w[j]")
          done
          lines[i]="${(j: :)out}$cr" ;;
      esac
    done
    if [[ $backup == yes ]]; then
      bak=$f.bak-agent-keyring
      [[ -e $bak ]] && bak=$f.bak-agent-keyring-$(date +%Y%m%d%H%M%S)
      cp -p "$f" "$bak" && print "백업: $(ks_short_path "$bak") (원래 값이 들어 있음. 확인한 뒤 지움)"
    fi
    print -rl -- "${(@)lines:#$sep}" > "$f"   # 빈 줄은 남기고 지울 줄만 뺌
    print "원본에서 지움: $(ks_short_path "$f")"
  done
elif ! $remove && (( moved > 0 )); then
  print '원본 파일의 값은 그대로 남아 있음. 지우려면 --remove-source 로 다시 실행'
fi
exit $failed
