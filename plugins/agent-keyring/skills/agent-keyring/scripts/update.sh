#!/bin/zsh
# agent-keyring 업데이트 (macOS). GitHub 의 최신 버전(VERSION)과 이 스킬의 버전을 비교하고,
# 수동 설치(~/.claude/skills/agent-keyring 등)면 스킬 폴더를 최신본으로 바꾼다.
# 플러그인으로 설치한 경우(경로에 /plugins/cache/ 포함)는 파일을 바꾸지 않고 플러그인 업데이트 방법을 안내한다.
# 스킬 폴더에는 설정 · 비밀이 없다(설정은 ~/.config/agent-keyring, 비밀은 키체인). 교체해도 항목은 그대로다.
# 사용: update.sh            새 버전이 있으면 받아 적용
#       update.sh --check    비교 결과만 출력
# 출력 첫 줄: current=<이 스킬 버전> latest=<최신 버전> status=<up-to-date|update-available|updated|plugin|unknown>
# 이전 버전은 ${XDG_CACHE_HOME:-~/.cache}/agent-keyring/backup/<이전 버전> 에 둔다 (스킬 폴더 밖. 안에 두면 같은 스킬이 둘로 보임)
# 바꿀 때: KS_UPDATE_REPO(기본 agent-place/marketplace), KS_UPDATE_REF(브랜치, 기본 main)
# 첫 줄 뒤에, 2.1.x 이하가 ~/.zshrc 에 남긴 셸 로드 줄이 있으면 그 위치와 지우는 방법(clean-shell.sh)을 알린다
set -u
dir=${0:A:h}

# ~/.zshrc 에 예전 셸 로드 줄이 남아 있으면 알림 (clean-shell.sh --check 의 둘째 줄부터)
shell_hint() {
  local o
  [[ -x $dir/clean-shell.sh || -r $dir/clean-shell.sh ]] || return 0
  o=$(zsh "$dir/clean-shell.sh" --check 2> /dev/null)
  [[ $o == shell=found* ]] && print -r -- "${o#*$'\n'}"
  return 0
}
skill=${dir:h}
repo=${KS_UPDATE_REPO:-agent-place/marketplace}
ref=${KS_UPDATE_REF:-main}
sub=plugins/agent-keyring/skills/agent-keyring
current=$( [[ -r $skill/VERSION ]] && tr -d ' \r\n' < $skill/VERSION )
current=${current:-0.0.0}

latest=$(curl -fsSL --max-time 10 "https://raw.githubusercontent.com/$repo/$ref/$sub/VERSION" 2>/dev/null | tr -d ' \r\n')
if [[ -z $latest ]]; then
  print "current=$current latest=? status=unknown"
  print "최신 버전을 확인하지 못했습니다 (네트워크 또는 저장소 접근)." >&2
  exit 3
fi

# $2 가 $1 보다 높은 버전이면 참 (x.y.z 숫자 비교)
newer() {
  [[ $1 != $2 ]] && [[ $(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | tail -1) == $2 ]]
}
if ! newer "$current" "$latest"; then
  print "current=$current latest=$latest status=up-to-date"
  shell_hint
  exit 0
fi
if [[ ${1:-} == --check ]]; then
  print "current=$current latest=$latest status=update-available"
  shell_hint
  exit 0
fi
if [[ $skill == */plugins/cache/* ]]; then
  print "current=$current latest=$latest status=plugin"
  print "플러그인으로 설치되어 있습니다. Claude Code 의 /plugin 에서 agent-place 마켓플레이스를 갱신한 뒤 agent-keyring 를 업데이트하십시오."
  shell_hint
  exit 0
fi

tmp=$(mktemp -d) || exit 1
trap 'rm -rf "$tmp"' EXIT
if ! curl -fsSL --max-time 60 "https://codeload.github.com/$repo/tar.gz/refs/heads/$ref" | tar -xz -C "$tmp"; then
  print "current=$current latest=$latest status=unknown"
  print "최신본을 내려받지 못했습니다." >&2
  exit 1
fi
src=( $tmp/*/$sub(N/) )
if (( ! $#src )) || [[ ! -r $src[1]/SKILL.md || ! -r $src[1]/VERSION ]]; then
  print "current=$current latest=$latest status=unknown"
  print "내려받은 파일에 스킬이 없습니다." >&2
  exit 1
fi

backup=${XDG_CACHE_HOME:-$HOME/.cache}/agent-keyring/backup/$current
rm -rf "$backup" && mkdir -p "${backup:h}" && cp -R "$skill" "$backup" || { print "이전 버전을 백업하지 못해 중단합니다." >&2; exit 1; }
rsync -a --delete "$src[1]/" "$skill/" || { print "교체 중 실패했습니다. 이전 버전: $backup" >&2; exit 1; }
chmod +x "$skill"/scripts/*.sh 2>/dev/null
print "current=$current latest=$latest status=updated"
print "이전 버전은 $backup 에 두었습니다. 새 셸부터 반영됩니다."
shell_hint
