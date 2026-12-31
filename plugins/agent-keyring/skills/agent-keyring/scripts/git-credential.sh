#!/bin/sh
# agent-keyring git 연결 파일. git.sh connect 가 설정 폴더(~/.config/agent-keyring/)에 복사하고, git 설정의 credential.<주소>.helper 가 이 파일을 부른다.
# 플러그인 폴더는 버전마다 경로가 바뀌고 이전 버전은 지워지므로, 바뀌지 않는 이 위치에서 지금 설치된 스킬의 git.sh 를 찾아 넘긴다.
# 사용(git 이 부름): git-credential.sh NAME get|store|erase
#   스킬이 없으면(플러그인 삭제) macOS 는 암호화하지 않은 값만 키체인에서 직접 읽어 준다. 암호문(ks1:)은 git 에 주지 않고 이유를 알린 뒤 중단한다
name=${1:-}
[ "${2:-}" = get ] || { cat > /dev/null; exit 0; }
conf=$(cd "$(dirname "$0")" && pwd)

find_skill() {
  s=
  [ -r "$conf/git-skill-path" ] && s=$(cat "$conf/git-skill-path")
  [ -n "$s" ] && [ -f "$s/scripts/git.sh" ] && { printf '%s\n' "$s"; return 0; }
  # 플러그인 캐시(<마켓>/agent-keyring/<버전>)는 가장 높은 버전부터, 그다음 스킬 폴더
  for v in $(ls -d "$HOME"/.claude/plugins/cache/*/agent-keyring/*/ "$HOME"/.codex/plugins/cache/*/agent-keyring/*/ 2> /dev/null |
             sed 's|/$||; s|.*/||' | sort -t. -k1,1nr -k2,2nr -k3,3nr | uniq); do
    for s in "$HOME"/.claude/plugins/cache/*/agent-keyring/"$v"/skills/agent-keyring "$HOME"/.codex/plugins/cache/*/agent-keyring/"$v"/skills/agent-keyring; do
      [ -f "$s/scripts/git.sh" ] && { printf '%s\n' "$s"; return 0; }
    done
  done
  for s in "$HOME"/.claude/skills/agent-keyring "$HOME"/.agents/skills/agent-keyring "$HOME"/.codex/skills/agent-keyring "$HOME"/.gemini/skills/agent-keyring; do
    [ -f "$s/scripts/git.sh" ] && { printf '%s\n' "$s"; return 0; }
  done
  return 1
}

if skill=$(find_skill); then
  exec sh "$skill/scripts/git.sh" get "$name"
fi

stop() { echo "agent-keyring: $1" >&2; echo quit=1; exit 0; }
cat > /dev/null
[ "$(uname)" = Darwin ] || stop "키링 스킬을 찾지 못했습니다. 다시 설치하거나, 이 연결을 지우려면 git config 의 credential 설정에서 git-credential.sh 줄을 삭제하십시오."
[ -e "$conf/hold.json" ] && stop "키링이 임시 잠금(사용 차단) 상태이고 키링 스킬이 없습니다. 스킬을 다시 설치한 뒤 잠금을 푸십시오."
pw=$(security find-generic-password -s "keyring/$name" -w ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} 2> /dev/null) || stop "keyring/$name 항목이 없습니다."
case $pw in
  ks1:*) stop "keyring/$name 값이 암호화되어 있는데 키링 스킬이 없습니다. 스킬을 다시 설치하면 사용할 수 있습니다. 키링을 더 쓰지 않으려면 다시 설치한 뒤 에이전트에 \"키링 삭제해줘\" 라고 요청해 암호화를 풀고 삭제하십시오." ;;
esac
# 1,200바이트부터는 나눠 저장한 값이라 여기서 잇지 않는다
[ ${#pw} -lt 1200 ] || stop "keyring/$name 값이 길어 키링 스킬 없이 읽지 못합니다. 스킬을 다시 설치하십시오."
user=$(security find-generic-password -s "keyring/$name" ${KS_KEYCHAIN:+"$KS_KEYCHAIN"} 2> /dev/null | sed -n 's/^ *"acct"<blob>="\(.*\)"$/\1/p')
[ -n "$user" ] || stop "keyring/$name 의 사용자 이름을 읽지 못했습니다."
printf 'username=%s\npassword=%s\n' "$user" "$pw"
