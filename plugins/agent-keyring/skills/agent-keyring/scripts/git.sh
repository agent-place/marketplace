#!/bin/sh
# git 이 키링 항목으로 로그인하게 연결한다(macOS · 리눅스). 잠금을 써도 값을 키링이 열어서 git 에 준다.
# 사용: git.sh connect NAME [--host 호스트] [--global]   지금 저장소(--global 이면 모든 저장소)의 git 설정에 연결. 같은 항목을 security 로 직접 읽던 설정은 지운다
#       git.sh disconnect NAME [--host 호스트] [--global] 연결 해지(항목은 그대로)
#       git.sh disconnect --all                          연결한 모든 저장소 · 전역 설정에서 해지하고 연결 파일을 지운다(키링 삭제 준비 uninstall 이 부름).
#                                                        대상은 connect 가 설정 폴더의 git-connected 에 적은 git 설정 파일과 지금 저장소 · 전역 설정
#       git.sh check [--quiet]                           keyring/ 항목을 security · secret-tool 로 직접 읽는 git · 셸 설정을 찾는다(값은 출력하지 않음).
#                                                        --quiet: 찾았을 때만 출력
#       git.sh get NAME                                  (내부) git 이 연결 파일(git-credential.sh)을 거쳐 부른다. 값이 표준 출력으로 나가므로 직접 실행하지 않는다
# 호스트를 주지 않으면 지금 저장소의 origin(https), 없으면 항목의 웹사이트 칸. 항목의 웹사이트와 같거나 하위 · 상위 도메인이 아니면 거부한다
# 종료 코드: 0 성공, 1 실패, 2 사용법 오류, 44 항목 없음
set -u
dir=$(cd "$(dirname "$0")" && pwd)
conf=${KS_CONF_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/agent-keyring}
shim=$conf/git-credential.sh
list=$conf/git-connected
mac=; [ "$(uname)" = Darwin ] && mac=1

usage() { echo '사용: git.sh connect NAME [--host 호스트] [--global] | disconnect NAME [--host 호스트] [--global] | disconnect --all | check [--quiet]' >&2; exit 2; }
attr() { if [ -n "$mac" ]; then osascript -l JavaScript "$dir/kc.js" get "$1" "$2" 2> /dev/null; else node "$dir/linux/keyring.js" get "$1" "$2" 2> /dev/null; fi; }
with() { if [ -n "$mac" ]; then "$dir/with-keyring.sh" "$@"; else node "$dir/linux/keyring.js" with "$@"; fi; }
# 주소에서 호스트[:포트]만 소문자로
hostof() { printf '%s\n' "$1" | sed 's|^[a-zA-Z][a-zA-Z0-9+.-]*://||; s|[/?#].*$||; s|^.*@||' | tr 'A-Z' 'a-z'; }
# 두 호스트가 같거나 한쪽이 다른 쪽의 하위 도메인이면 0. 포트는 양쪽에 다 있을 때만 비교한다
same_host() {
  a=${1%%:*} b=${2%%:*}
  [ -n "$a" ] && [ -n "$b" ] || return 1
  case $1 in *:*) case $2 in *:*) [ "${1##*:}" = "${2##*:}" ] || return 1 ;; esac ;; esac
  [ "$a" = "$b" ] && return 0
  case $a in *.*) ;; *) return 1 ;; esac
  case $b in *.*) ;; *) return 1 ;; esac
  case $a in *".$b") return 0 ;; esac
  case $b in *".$a") return 0 ;; esac
  return 1
}

cmd=${1:-}; [ $# -gt 0 ] && shift
name=; host=; scope=--local; quiet=; all=
while [ $# -gt 0 ]; do
  case $1 in
    --host) [ $# -ge 2 ] || usage; host=$(hostof "$2"); shift ;;
    --global) scope=--global ;;
    --quiet) quiet=1 ;;
    --all) all=1 ;;
    -*) usage ;;
    *) [ -z "$name" ] || usage; name=${1#keyring/} ;;
  esac
  shift
done

if [ "$cmd" = check ]; then
  [ -z "$name" ] || usage
  re='(find-generic-password|secret-tool +lookup).*keyring/'
  found=$(
    git config --show-origin --get-regexp '^credential\..*helper$' 2> /dev/null | grep -E "$re" |
      sed -E 's|^([^	]*)	.*keyring/([A-Za-z0-9_]+).*|  git 설정 \1 (항목 \2)|'
    for f in "$HOME/.zshrc" "$HOME/.zprofile" "$HOME/.zshenv" "$HOME/.bashrc" "$HOME/.bash_profile" "$HOME/.profile"; do
      [ -r "$f" ] && grep -nE "$re" "$f" | sed -E "s|^([0-9]+):.*keyring/([A-Za-z0-9_]+).*|  셸 설정 $f:\\1 (항목 \\2)|"
    done
  )
  if [ -n "$found" ]; then
    echo '키링을 거치지 않고 저장소를 직접 읽는 설정이 있습니다. 잠금을 쓰면 암호문을 읽어 로그인에 실패합니다:'
    printf '%s\n' "$found"
    echo 'git 설정은 git.sh connect NAME 으로 바꿀 수 있습니다'
  elif [ -z "$quiet" ]; then
    echo '저장소를 직접 읽는 git · 셸 설정 없음'
  fi
  exit 0
fi

# 이 범위의 git 설정 파일: 전역은 --global, 저장소는 설정 파일의 절대 경로(워크트리는 본 저장소의 설정). 저장소 밖이면 실패
target() {
  [ "$scope" = --local ] || { echo --global; return 0; }
  g=$(git rev-parse --git-common-dir 2> /dev/null) && g=$(cd "$g" 2> /dev/null && pwd) && [ -f "$g/config" ] && printf '%s\n' "$g/config"
}
# 목록에서 대상 하나를 뺀다. 비면 파일을 지운다
unlist() {
  [ -f "$list" ] || return 0
  grep -vxF -e "$1" "$list" > "$list.tmp"
  if [ -s "$list.tmp" ]; then mv -f "$list.tmp" "$list"; else rm -f "$list.tmp" "$list"; fi
}
# 이 설정 폴더의 연결 파일을 부르는 도우미만(다른 설정 폴더의 연결은 건드리지 않음)
any="^!'$(printf '%s' "$shim" | sed "s/'/'\\\\''/g; s/[][\\.*^\$+?(){}|]/\\\\&/g")' [A-Z0-9_]+\$"
# 대상(--global 또는 설정 파일)에서 연결 도우미가 있는 키 이름
keys_in() {
  case $1 in --global) set -- --global ;; *) set -- --file "$1" ;; esac
  git config "$@" --name-only --get-regexp '^credential\..*helper$' "$any" 2> /dev/null | sort -u
}

if [ -n "$all" ]; then
  [ "$cmd" = disconnect ] && [ -z "$name$host" ] && [ "$scope" = --local ] || usage
  if ! command -v git > /dev/null 2>&1; then echo 'git 연결 없음'; exit 0; fi
  targets=$({ echo --global; target; [ -f "$list" ] && cat "$list"; } | awk 'NF && !s[$0]++')
  n=0; bad=; gone=
  while IFS= read -r t; do
    if [ "$t" = --global ]; then where='모든 저장소'; else
      where=${t%/config}; where=${where%/.git}
      if [ ! -f "$t" ]; then gone=1; echo "저장소를 찾지 못해 건너뜀: $where"; continue; fi
    fi
    left=
    while IFS= read -r k; do
      [ -n "$k" ] || continue
      case $t in --global) set -- --global ;; *) set -- --file "$t" ;; esac
      if git config "$@" --unset-all "$k" "$any" 2> /dev/null; then
        # 빈 줄(앞의 도우미를 비우는 표시)만 남았으면 함께 지운다
        git config "$@" --get-all "$k" 2> /dev/null | grep -q . || git config "$@" --unset-all "$k" '^$' 2> /dev/null
        u=${k#credential.}; n=$((n + 1)); echo "git 연결을 해지했습니다: ${u%.helper} ($where)"
      else
        left=1; bad=1; echo "실패: git 설정을 고치지 못했습니다: $k ($where)"
      fi
    done <<EOF
$(keys_in "$t")
EOF
    [ -n "$left" ] || unlist "$t"
  done <<EOF
$targets
EOF
  if [ -n "$gone$bad" ]; then
    # 옮긴 저장소의 git 설정이 이 파일을 부를 수 있으므로 남긴다(스킬이 없으면 macOS 는 평문 항목을 직접 읽음)
    echo "해지하지 못한 저장소가 있어 연결 파일을 남겼습니다: $shim"
  else
    rm -f "$shim" "$conf/git-skill-path" "$list"
    [ "$n" -gt 0 ] || echo 'git 연결 없음'
  fi
  [ -z "$bad" ]; exit
fi

case $cmd in get|connect|disconnect) ;; *) usage ;; esac
printf '%s' "$name" | LC_ALL=C grep -qE '^[A-Z0-9_]+$' || usage
case $name in KS_*) echo "쓸 수 없는 이름: $name" >&2; exit 44 ;; esac

if [ "$cmd" = get ]; then
  # git 자격 증명 형식: 표준 입력 key=value 줄, 표준 출력 username · password. quit=1 이면 git 이 다른 방법을 묻지 않고 멈춘다
  if [ -t 1 ]; then echo '값을 터미널에 쓰지 않습니다. git 이 부르는 명령입니다' >&2; exit 2; fi
  proto=; want=; asked=
  while IFS= read -r line && [ -n "$line" ]; do
    case $line in
      protocol=*) proto=${line#*=} ;;
      host=*) want=$(hostof "${line#*=}") ;;
      username=*) asked=${line#*=} ;;
    esac
  done
  say() { echo "agent-keyring: $1" >&2; }
  if [ "$proto" != https ]; then say "https 주소에만 값을 줍니다 ($proto)"; exit 0; fi
  if ! user=$(attr "$name" user) || [ -z "$user" ]; then say "없음: keyring/$name"; exit 0; fi
  if ! same_host "$want" "$(hostof "$(attr "$name" site)")"; then say "keyring/$name 의 웹사이트와 다른 주소라 값을 주지 않습니다: $want"; exit 0; fi
  # 주소에 다른 사용자 이름이 있으면(https://other@host/...) 이 항목의 계정이 아니다
  if [ -n "$asked" ] && [ "$asked" != "$user" ]; then say "keyring/$name 은 $asked 계정의 항목이 아닙니다"; exit 0; fi
  # 값을 다 받은 뒤에만 내보낸다. 잠김(6) 등 이유 문구는 with 가 표준 오류로 낸다
  if out=$(with "$name:PW" sh -c 'eval "p=\$$1"; printf "password=%s" "$p"' sh "${name}_PW" < /dev/null); then
    case $out in
      *"
"*) say "keyring/$name 값에 줄바꿈이 있어 git 에 쓸 수 없습니다"; echo quit=1 ;;
      *) printf 'username=%s\n%s\n' "$user" "$out" ;;
    esac
  else
    echo quit=1
  fi
  exit 0
fi

command -v git > /dev/null 2>&1 || { echo 'git 이 없습니다' >&2; exit 1; }
if [ "$scope" = --local ] && ! git rev-parse --git-dir > /dev/null 2>&1; then
  echo 'git 저장소 안에서 실행하거나 --global 을 붙이십시오' >&2; exit 1
fi
site=$(hostof "$(attr "$name" site)")
if [ -z "$host" ]; then
  origin=$(git config --get remote.origin.url 2> /dev/null)
  case $scope:$origin in --local:https://*) host=$(hostof "$origin") ;; *) host=$site ;; esac
fi
[ -n "$host" ] || { echo '호스트를 정하지 못했습니다. --host 를 주십시오' >&2; exit 1; }
key=credential.https://$host.helper
ours="git-credential\\.sh'? $name\$"
where='이 저장소'; [ "$scope" = --global ] && where='모든 저장소'
# 값이 정규식과 맞는 줄을 지운다. 없으면 그대로
drop() { git config "$scope" --unset-all "$1" "$2" 2> /dev/null; }
# 그 키에 빈 줄(앞의 도우미를 비우는 표시)만 남았으면 지운다
tidy() { git config "$scope" --get-all "$1" 2> /dev/null | grep -q . || drop "$1" '^$'; }

if [ "$cmd" = disconnect ]; then
  git config "$scope" --get-all "$key" 2> /dev/null | grep -qE "$ours" || { echo "연결되어 있지 않습니다: https://$host ($where)"; exit 0; }
  drop "$key" "$ours"; tidy "$key"
  t=$(target) && [ -z "$(keys_in "$t")" ] && unlist "$t"
  echo "git 연결을 해지했습니다: https://$host -> keyring/$name ($where)"
  exit 0
fi

attr "$name" user | grep -q . || { echo "없음: keyring/$name" >&2; exit 44; }
[ -n "$site" ] || { echo "keyring/$name 의 웹사이트 칸이 비어 있습니다. https://$host 를 저장한 뒤 다시 실행하십시오" >&2; exit 1; }
same_host "$host" "$site" || { echo "keyring/$name 의 웹사이트($site)와 다른 호스트입니다: $host" >&2; exit 1; }
direct="(find-generic-password|secret-tool +lookup).*keyring/$name([^A-Z0-9_]|\$)"
others=$(git config "$scope" --get-all "$key" 2> /dev/null | grep . | grep -vE "$ours|$direct")
[ -z "$others" ] || { echo "https://$host 에 다른 자격 증명 설정이 있어 바꾸지 않았습니다: $key" >&2; exit 1; }
mkdir -p "$conf" && chmod 700 "$conf" &&
  cp "$dir/git-credential.sh" "$shim.tmp" && chmod 700 "$shim.tmp" && mv -f "$shim.tmp" "$shim" &&
  printf '%s\n' "${dir%/scripts}" > "$conf/git-skill-path" || { echo "연결 파일을 만들지 못했습니다: $shim" >&2; exit 1; }
replaced=
for k in credential.helper "$key"; do
  if git config "$scope" --get-all "$k" 2> /dev/null | grep -qE "$direct"; then drop "$k" "$direct"; tidy "$k"; replaced=1; fi
done
drop "$key" "$ours"; drop "$key" '^$'
q=$(printf '%s' "$shim" | sed "s/'/'\\\\''/g")
# 빈 줄은 이 주소에서 앞의 도우미(osxkeychain 등)를 쓰지 않게 한다. 다른 계정의 저장된 값이 먼저 쓰이지 않게
git config "$scope" --add "$key" '' && git config "$scope" --add "$key" "!'$q' $name" || { echo 'git 설정을 쓰지 못했습니다' >&2; exit 1; }
# 키링을 지울 때 한 번에 해지하도록 연결한 git 설정 파일을 적어 둔다
if t=$(target) && ! grep -qxF -e "$t" "$list" 2> /dev/null; then printf '%s\n' "$t" >> "$list"; fi
echo "git 을 키링에 연결했습니다: https://$host -> keyring/$name ($where)"
[ -z "$replaced" ] || echo '저장소를 직접 읽던 예전 설정은 지웠습니다'
