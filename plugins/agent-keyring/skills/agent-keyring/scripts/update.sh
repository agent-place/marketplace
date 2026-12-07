#!/bin/zsh
# agent-keyring 업데이트 (macOS). GitHub 의 최신 버전(VERSION)과 이 스킬의 버전을 비교하고,
# 수동 설치(~/.claude/skills/agent-keyring 등)면 스킬 폴더를 최신본으로 바꾼다.
# 플러그인으로 설치한 경우는 파일을 바꾸지 않는다. Claude Code 플러그인(경로에 /plugins/cache/ 포함)은 claude CLI 로
# 마켓플레이스를 갱신하고 플러그인을 올린다(재시작하면 적용). CLI 가 없거나 실패하면, 그리고 Codex · Antigravity 는 방법을 안내한다.
# 스킬 폴더에는 설정 · 비밀이 없다(설정은 ~/.config/agent-keyring, 비밀은 키체인). 교체해도 항목은 그대로다.
# 사용: update.sh            새 버전이 있으면 받아 적용 (사용자가 요청했을 때)
#       update.sh --check    지금 GitHub 에서 확인하고 비교 결과 출력 (사용자가 요청했을 때)
#       update.sh --notice   자동 확인. 목록(kc.js list)이 부른다. 네트워크를 기다리지 않고, 알릴 것이 없으면 아무것도 출력하지 않는다
#         - GitHub 확인은 일주일에 한 번만, 백그라운드(--refresh)로 한다. 결과는 다음 --notice 가 읽는다
#         - 알릴 것: 지난번 뒤 바뀐 버전의 변경 내역(한 번), 새 버전(확인한 주에 한 번), 예전 셸 로드 줄(확인한 주에 한 번)
#         - 알릴 것이 있으면 첫 줄이 [agent-keyring 알림]
#       update.sh --refresh  GitHub 에서 최신 버전 · 변경 내역을 받아 기록만 함 (--notice 가 백그라운드로 실행)
# --check · 적용의 출력 첫 줄: current=<이 스킬 버전> latest=<최신 버전> status=<up-to-date|update-available|updated|plugin|unknown>
# 첫 줄 뒤에 변경 내역(스킬 폴더의 CHANGELOG.md)을 보여 준다
#   == 이번에 적용된 변경 내역 (<이전> → <현재>) ==   지난번 실행 뒤 버전이 바뀌었으면 (플러그인 자동 업데이트 포함)
#   == 새 버전 변경 내역 (<현재> → <최신>) ==          새 버전이 있으면 (GitHub 의 CHANGELOG.md)
#   == 적용한 변경 내역 (<이전> → <최신>) ==            이번 실행에서 새 버전을 적용했으면
# 기록 (${XDG_CACHE_HOME:-~/.cache}/agent-keyring): seen-version(지난번에 본 버전), last-check(마지막 GitHub 확인 시각 · 그때 최신 버전),
#   latest-CHANGELOG.md(새 버전이 있을 때 받아 둔 변경 내역), notified(새 버전을 마지막으로 알린 시각)
# 그 뒤에, 2.1.x 이하가 ~/.zshrc 에 남긴 셸 로드 줄이 있으면 그 위치와 지우는 방법(clean-shell.sh)을 알린다
# 이전 버전은 ${XDG_CACHE_HOME:-~/.cache}/agent-keyring/backup/<이전 버전> 에 둔다 (스킬 폴더 밖. 안에 두면 같은 스킬이 둘로 보임)
# 바꿀 때: KS_UPDATE_REPO(기본 agent-place/marketplace), KS_UPDATE_REF(브랜치, 기본 main)
set -u
dir=${0:A:h}
mode=${1:-}
case $mode in
  ''|--check|--notice|--refresh) ;;
  *) print "사용: update.sh [--check | --notice]" >&2; exit 2 ;;
esac

# ~/.zshrc 에 예전 셸 로드 줄이 남아 있으면 알림 (clean-shell.sh --check 의 둘째 줄부터)
shell_hint() {
  local o
  [[ -x $dir/clean-shell.sh || -r $dir/clean-shell.sh ]] || return 0
  o=$(zsh "$dir/clean-shell.sh" --check 2> /dev/null)
  [[ $o == shell=found* || $o == shell=manual* ]] && print -r -- "${o#*$'\n'}"
  return 0
}
skill=${dir:h}
repo=${KS_UPDATE_REPO:-agent-place/marketplace}
ref=${KS_UPDATE_REF:-main}
sub=plugins/agent-keyring/skills/agent-keyring
current=$( [[ -r $skill/VERSION ]] && tr -d ' \r\n' < $skill/VERSION )
current=${current:-0.0.0}
cache_dir=${XDG_CACHE_HOME:-$HOME/.cache}/agent-keyring
seen_file=$cache_dir/seen-version
check_file=$cache_dir/last-check
remote_log_file=$cache_dir/latest-CHANGELOG.md
notified_file=$cache_dir/notified
week=$(( 7 * 24 * 3600 ))
now=$(date +%s)

# $2 가 $1 보다 높은 버전이면 참 (x.y.z 숫자 비교)
newer() {
  [[ $1 != $2 ]] && [[ $(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | tail -1) == $2 ]]
}

# GitHub 에서 최신 버전을 받아 $latest 에 두고 기록. 새 버전이면 변경 내역도 받아 둠.
# 받지 못해도 시각은 기록한다(자동 확인은 일주일 동안 다시 시도하지 않음)
fetch_latest() {
  local log=''
  latest=$(curl -fsSL --max-time 10 "https://raw.githubusercontent.com/$repo/$ref/$sub/VERSION" 2> /dev/null | tr -d ' \r\n')
  [[ -n $latest ]] && newer "$current" "$latest" &&
    log=$(curl -fsSL --max-time 10 "https://raw.githubusercontent.com/$repo/$ref/$sub/CHANGELOG.md" 2> /dev/null)
  mkdir -p "$cache_dir" 2> /dev/null || return 0
  print -r -- "$now"$'\n'"$latest" > "$check_file" 2> /dev/null
  if [[ -n $log ]]; then
    print -r -- "$log" > "$remote_log_file" 2> /dev/null
  else
    rm -f "$remote_log_file"
  fi
  return 0
}

if [[ $mode == --refresh ]]; then
  fetch_latest
  exit 0
fi

# 변경 내역 글($1)에서 $2 < 버전 <= $3 인 절만 출력. $2 가 - 이면 $3 절만
changes_between() {
  local line v on=false
  for line in "${(@f)1}"; do
    line=${line%$'\r'}
    if [[ $line =~ '^## ([0-9]+\.[0-9]+\.[0-9]+)' ]]; then
      v=$match[1]
      if [[ $2 == - ]]; then
        [[ $v == $3 ]] && on=true || on=false
      elif newer "$2" "$v" && ! newer "$3" "$v"; then
        on=true
      else
        on=false
      fi
      [[ $on == true ]] && print -r -- "$line"
      continue
    fi
    [[ $line == '#'* ]] && { on=false; continue; }
    [[ $on == true && -n $line ]] && print -r -- "$line"
  done
  return 0
}

# 제목 줄($1)과 변경 내역($2 글에서 $3 ~ $4 사이)을 내용이 있을 때만 출력
print_changes() {
  local body
  body=$(changes_between "$2" "$3" "$4")
  [[ -n $body ]] && { print -r -- "$1"; print -r -- "$body"; }
  return 0
}

# 지난번 실행 뒤 이 스킬의 버전이 바뀌었으면(플러그인 자동 업데이트 등) 그 사이 변경 내역을 만들어 둠.
# 기록이 없는데 예전에 쓰던 흔적(설정 파일 · 업데이트 백업)이 있으면 현재 버전의 절만 보여 줌. 처음 설치면 보여 주지 않음
applied=''
seen=$( [[ -r $seen_file ]] && tr -d ' \r\n' < $seen_file )
local_log=$( [[ -r $skill/CHANGELOG.md ]] && cat -- "$skill/CHANGELOG.md" )
conf_root=${XDG_CONFIG_HOME:-$HOME/.config}
if [[ -n $seen ]]; then
  newer "$seen" "$current" && applied=$(print_changes "== 이번에 적용된 변경 내역 ($seen → $current) ==" "$local_log" "$seen" "$current")
elif [[ -e $conf_root/agent-keyring/config.json || -e $conf_root/keychain-secrets/config.json || -d $cache_dir/backup ]]; then
  applied=$(print_changes "== 이번에 적용된 변경 내역 ($current) ==" "$local_log" - "$current")
fi
# 이번에 본 버전을 기록 (새 버전 적용에 성공하면 아래에서 최신 버전으로 다시 씀)
mkdir -p "$cache_dir" 2> /dev/null && print -r -- "$current" > "$seen_file" 2> /dev/null

# Claude Code 플러그인 캐시(<plugins>/cache/<마켓>/agent-keyring/<버전>)에서 실행 중이면 이 버전보다 낮은 버전 폴더를 지운다.
# 그 버전을 쓰는 프로세스(폴더의 .in_use/<PID>)가 살아 있거나, installed_plugins.json 이 가리키는 폴더면 남긴다(다음 실행 때 다시 봄)
prune_old_cache() {
  local root=${skill:h:h} vdir pdir sib v f alive
  vdir=${root:h}
  pdir=${vdir:h:h:h}
  [[ ${vdir:t} == agent-keyring && ${vdir:h:h:t} == cache && ${pdir:t} == plugins ]] || return 0
  for sib in $vdir/*(N/); do
    v=${sib:t}
    [[ $sib != $root && $v =~ '^[0-9]+\.[0-9]+\.[0-9]+$' ]] && newer "$v" "$current" || continue
    grep -qF -- "\"$sib\"" "$pdir/installed_plugins.json" 2> /dev/null && continue
    alive=0
    for f in $sib/.in_use/*(N); do
      # PID 가 아닌 표시는 모르는 것이라 남김. 다른 사용자의 프로세스(권한 없음)도 살아 있는 것으로 봄
      if [[ ${f:t} != <-> ]] || kill -0 ${f:t} 2> /dev/null || [[ $(kill -0 ${f:t} 2>&1) == *permit* ]]; then alive=1; break; fi
    done
    (( alive )) || rm -rf -- "$sib"
  done
  return 0
}
[[ $mode == --refresh ]] || prune_old_cache
show_applied() { [[ -n $applied ]] && print -r -- "$applied"; return 0; }

# 새 버전의 변경 내역 (받아 둔 GitHub 의 CHANGELOG.md). 없으면 조용히 넘어감
show_upcoming() {
  [[ -r $remote_log_file ]] || return 0
  print_changes "== 새 버전 변경 내역 ($current → $latest) ==" "$(cat -- "$remote_log_file")" "$current" "$latest"
}

if [[ $mode == --notice ]]; then
  last=0 latest=''
  [[ -r $check_file ]] && { read -r last; read -r latest; } < $check_file
  [[ $last == <-> ]] || last=0
  notified=$( [[ -r $notified_file ]] && tr -d ' \r\n' < $notified_file )
  [[ $notified == <-> ]] || notified=0
  out=$applied
  # 새 버전: GitHub 을 확인한 뒤 처음 한 번만 알림 (확인이 일주일에 한 번이므로 알림도 일주일에 한 번)
  if [[ -n $latest ]] && newer "$current" "$latest" && (( last > notified )); then
    out+=${out:+$'\n'}"== 새 버전 $latest 있음 (현재 $current). 설치 방법 대신 "지금 이 세션에서 업데이트할까요?" 라고 묻고, 동의하면 update.sh =="
    up=$(show_upcoming)
    [[ -n $up ]] && out+=$'\n'$up
    print -r -- "$now" > "$notified_file" 2> /dev/null
  fi
  # 일주일에 한 번: 백그라운드로 GitHub 확인(결과는 다음 번에 읽음), 예전 셸 로드 줄 점검
  if (( now - last >= week )); then
    print -r -- "$now"$'\n'"$latest" > "$check_file" 2> /dev/null
    zsh "${0:A}" --refresh < /dev/null > /dev/null 2>&1 &!
    hint=$(shell_hint)
    [[ -n $hint ]] && out+=${out:+$'\n'}$hint
  fi
  [[ -n $out ]] && { print '[agent-keyring 알림] 하던 작업을 마친 뒤 사용자에게 짧게 전한다'; print -r -- "$out"; }
  exit 0
fi

fetch_latest
if [[ -z $latest ]]; then
  print "current=$current latest=? status=unknown"
  show_applied
  print "최신 버전을 확인하지 못했습니다 (네트워크 또는 저장소 접근)." >&2
  exit 3
fi

if ! newer "$current" "$latest"; then
  print "current=$current latest=$latest status=up-to-date"
  show_applied
  shell_hint
  exit 0
fi
# 여기서 새 버전을 보여 주므로 자동 확인(--notice)이 같은 내용을 다시 알리지 않게 함
print -r -- "$now" > "$notified_file" 2> /dev/null
if [[ $mode == --check ]]; then
  print "current=$current latest=$latest status=update-available"
  show_applied
  show_upcoming
  shell_hint
  exit 0
fi
# Claude Code 플러그인이면 claude CLI 로 마켓플레이스를 갱신하고 플러그인을 올린다.
# 사용자가 업데이트에 동의한 뒤에만 이 스크립트(적용 모드)를 부르므로 묻지 않고 바로 실행한다.
# 성공하면 0. claude 가 없거나, 명령이 실패하거나, 설치 정보가 새 버전을 가리키지 않으면 1 (사유는 $claude_why)
claude_why=''
claude_update() {
  local root=${skill:h:h} mkt pdir
  mkt=${root:h:h:t}
  pdir=${root:h:h:h:h}
  if ! command -v claude > /dev/null 2>&1; then
    claude_why='claude 명령을 찾지 못했습니다'
    return 1
  fi
  if ! claude plugin marketplace update "$mkt" < /dev/null > /dev/null 2>&1; then
    claude_why="claude plugin marketplace update $mkt 실패"
    return 1
  fi
  if ! claude plugin update "agent-keyring@$mkt" < /dev/null > /dev/null 2>&1; then
    claude_why="claude plugin update agent-keyring@$mkt 실패"
    return 1
  fi
  if ! grep -qF -- "/agent-keyring/$latest\"" "$pdir/installed_plugins.json" 2> /dev/null; then
    claude_why="업데이트 뒤에도 설치 정보가 $latest 를 가리키지 않습니다"
    return 1
  fi
  return 0
}

# 에이전트의 플러그인 관리자가 설치한 곳이면 파일을 바꾸지 않는다. Claude Code 는 위의 claude_update 로 올리고,
# 그 밖(Codex · Antigravity)이나 claude_update 가 실패하면 그 관리자로 업데이트하게 안내한다
# (Gemini CLI 의 gemini skills install · 수동 복사는 아래에서 스킬 폴더를 바꾼다)
if [[ $skill == */plugins/cache/* ]] && claude_update; then
  print -r -- "$latest" > "$seen_file" 2> /dev/null
  print "current=$current latest=$latest status=updated"
  show_applied
  [[ -r $remote_log_file ]] && print_changes "== 적용한 변경 내역 ($current → $latest) ==" "$(cat -- "$remote_log_file")" "$current" "$latest"
  print "Claude Code 플러그인을 $latest 로 올렸습니다. Claude Code 를 다시 시작하면 적용됩니다(지금 세션은 $current 로 동작)."
  shell_hint
  exit 0
fi
plugin_hint=''
case $skill in
  */.codex/plugins/*) plugin_hint="Codex 플러그인으로 설치되어 있습니다. codex plugin marketplace upgrade agent-place 로 마켓플레이스를 갱신한 뒤 Codex 의 /plugins 에서 agent-keyring 를 업데이트하십시오." ;;
  */.gemini/config/plugins/*) plugin_hint="Antigravity 플러그인으로 설치되어 있습니다. 저장소 최신본의 plugins/agent-keyring 폴더로 agy plugin install 을 다시 실행하십시오." ;;
  */plugins/cache/*) plugin_hint="플러그인으로 설치되어 있습니다. 자동 업데이트를 하지 못했습니다($claude_why). Claude Code 의 /plugin 에서 agent-place 마켓플레이스를 갱신한 뒤 agent-keyring 를 업데이트하십시오." ;;
esac
if [[ -n $plugin_hint ]]; then
  print "current=$current latest=$latest status=plugin"
  show_applied
  show_upcoming
  print -r -- "$plugin_hint"
  shell_hint
  exit 0
fi

tmp=$(mktemp -d) || exit 1
trap 'rm -rf "$tmp"' EXIT
if ! curl -fsSL --max-time 60 "https://codeload.github.com/$repo/tar.gz/refs/heads/$ref" | tar -xz -C "$tmp"; then
  print "current=$current latest=$latest status=unknown"
  show_applied
  print "최신본을 내려받지 못했습니다." >&2
  exit 1
fi
src=( $tmp/*/$sub(N/) )
if (( ! $#src )) || [[ ! -r $src[1]/SKILL.md || ! -r $src[1]/VERSION ]]; then
  print "current=$current latest=$latest status=unknown"
  show_applied
  print "내려받은 파일에 스킬이 없습니다." >&2
  exit 1
fi

backup=$cache_dir/backup/$current
rm -rf "$backup" && mkdir -p "${backup:h}" && cp -R "$skill" "$backup" || { print "이전 버전을 백업하지 못해 중단합니다." >&2; exit 1; }
rsync -a --delete "$src[1]/" "$skill/" || { print "교체 중 실패했습니다. 이전 버전: $backup" >&2; exit 1; }
chmod +x "$skill"/scripts/*.sh 2>/dev/null
print -r -- "$latest" > "$seen_file" 2> /dev/null
print "current=$current latest=$latest status=updated"
print_changes "== 적용한 변경 내역 ($current → $latest) ==" "$( [[ -r $skill/CHANGELOG.md ]] && cat -- "$skill/CHANGELOG.md" )" "$current" "$latest"
print "이전 버전은 $backup 에 두었습니다. 새 셸부터 반영됩니다."
shell_hint
