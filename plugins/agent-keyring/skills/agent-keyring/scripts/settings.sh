#!/bin/zsh
# agent-keyring 셋업 (macOS). 셋업 창(setup.js)을 띄워 고른 내용을 적용한다.
#   - 설정 파일(비밀 없음): ${XDG_CONFIG_HOME:-~/.config}/agent-keyring/config.json
#   - 셸 연동: ~/.zshrc 의 표시 블록(>>> agent-keyring >>> ~ <<< agent-keyring <<<)에 로드 줄을 넣거나 뺌
#   - 동기화를 켜고 age 가 있으면 이 PC 의 age 키를 만들어 비밀 키는 키체인 keyring/KS_AGE_KEY 에, 공개 키는 설정 파일에 둠
# 사용: settings.sh   (창 없이 적용만 할 때: KS_SETUP_JSON='<설정 JSON>' settings.sh)
# 출력: 적용한 설정 요약. 비밀 키는 출력하지 않는다. 취소하면 종료 코드 1
set -u
dir=${0:A:h}
conf_dir=${XDG_CONFIG_HOME:-$HOME/.config}/agent-keyring
# 예전 이름(keychain-secrets)의 설정 폴더만 있으면 새 이름으로 옮김 (설정 · 동기화 기준 파일 유지)
[[ ! -e $conf_dir && -d ${conf_dir:h}/keychain-secrets ]] && mv "${conf_dir:h}/keychain-secrets" "$conf_dir"
conf=$conf_dir/config.json
zshrc=${ZDOTDIR:-$HOME}/.zshrc
begin='# >>> agent-keyring >>>'
end='# <<< agent-keyring <<<'
# 예전 이름의 표시 블록도 지움
old_begin='# >>> keychain-secrets >>>'
old_end='# <<< keychain-secrets <<<'
loader='() { local f=( ~/.claude/plugins/cache/*/agent-keyring/*/skills/agent-keyring/scripts/load-env.zsh(NnOn) ~/.claude/skills/agent-keyring/scripts/load-env.zsh(N) ); (( $#f )) && source $f[1] }'

# JSON 값 하나를 읽음 (경로 예: sync.method). 없으면 빈 문자열
json_get() {
  osascript -l JavaScript -e 'function run(a) { let v = JSON.parse(a[0] || "{}"); for (const k of a[1].split(".")) { v = (v || {})[k]; } return v === undefined || v === null ? "" : String(v); }' "$1" "$2"
}

# 앞 JSON 에 뒤 JSON 의 키를 덮어써 합침 (한 단계 깊이까지)
json_merge() {
  osascript -l JavaScript -e 'function run(a) { const b = JSON.parse(a[0] || "{}"), o = JSON.parse(a[1] || "{}"); for (const k of Object.keys(o)) { b[k] = (o[k] && typeof o[k] === "object" && !Array.isArray(o[k])) ? Object.assign({}, b[k] || {}, o[k]) : o[k]; } return JSON.stringify(b, null, 2); }' "$1" "$2"
}

current=$( [[ -r $conf ]] && cat "$conf" || print '{}' )

if [[ -n ${KS_SETUP_JSON:-} ]]; then
  chosen=$KS_SETUP_JSON
else
  names=$(osascript -l JavaScript "$dir/kc.js" list 2>/dev/null | cut -f1 | tr '\n' '\t')
  gdrive=( ~/Library/CloudStorage/GoogleDrive-*/(My\ Drive|내\ 드라이브)(N/) )
  icloud=( ~/Library/Mobile\ Documents/com~apple~CloudDocs(N/) )
  has_age=false
  command -v age > /dev/null && command -v age-keygen > /dev/null && has_age=true
  # 표시 블록이든 직접 넣은 source 줄이든 로드 줄이 있으면 셸 연동이 된 것으로 보고 창에서 체크해 둠
  has_shell=false
  [[ -r $zshrc ]] && grep -qE '(agent-keyring|keychain-secrets)/.*load-env\.zsh' "$zshrc" && has_shell=true
  detected=$(osascript -l JavaScript -e 'function run(a) { return JSON.stringify({ gdrive: a[0] ? a[0] + "/agent-keyring" : "", icloud: a[1] ? a[1] + "/agent-keyring" : "", age: a[2] === "true", shell: a[3] === "true" }); }' "${gdrive[1]:-}" "${icloud[1]:-}" "$has_age" "$has_shell")
  chosen=$(osascript -l JavaScript "$dir/setup.js" "$current" "$names" "$detected" 2>/dev/null) || { print "취소됨"; exit 1; }
fi

mkdir -p "$conf_dir"
merged=$(json_merge "$current" "$chosen")

# 셸 연동: 표시 블록을 지우고, 켜져 있으면 다시 넣음
shell_on=$(json_get "$merged" shell)
touch "$zshrc"
for pair in "$begin|$end" "$old_begin|$old_end"; do
  b=${pair%%|*}; e=${pair#*|}
  if grep -qF "$b" "$zshrc"; then
    sed -i '' "/^$b\$/,/^$e\$/d" "$zshrc"
    perl -0pi -e 's/\n+\z/\n/' "$zshrc"   # 블록을 빼며 남은 끝 빈 줄 정리
  fi
done
# 표시 블록 밖에 직접 넣은 로드 줄은 건드리지 않음. 그 줄이 있으면 블록을 또 넣지 않아 두 번 로드하지 않게 함
manual_shell=false
grep -qE '(agent-keyring|keychain-secrets)/.*load-env\.zsh' "$zshrc" && manual_shell=true
if [[ $shell_on == true && $manual_shell == false ]]; then
  print -r -- $'\n'"$begin"$'\n'"$loader"$'\n'"$end" >> "$zshrc"
fi

# 동기화를 켰으면 age 키 준비
method=$(json_get "$merged" sync.method)
age_note='필요 없음'
if [[ $method != none && -n $method ]]; then
  if ! command -v age-keygen > /dev/null; then
    age_note='age 미설치. brew install age 후 셋업을 다시 실행'
  elif security find-generic-password -s keyring/KS_AGE_KEY > /dev/null 2>&1 || security find-generic-password -s aisecrets/KS_AGE_KEY > /dev/null 2>&1 || security find-generic-password -s env/KS_AGE_KEY > /dev/null 2>&1; then
    age_note='이 PC 의 키 있음'
  else
    secret=$(age-keygen 2>/dev/null | grep '^AGE-SECRET-KEY-')
    pub=$(print -r -- "$secret" | age-keygen -y 2>/dev/null)
    print -r -- "add-generic-password -U -a \"$(hostname -s)\" -s \"keyring/KS_AGE_KEY\" -l \"keyring/KS_AGE_KEY\" -j \"agent-keyring 동기화용 age 비밀 키. 환경 변수 · 동기화 대상 아님\" -w \"$secret\"" | security -i > /dev/null
    unset secret
    if security find-generic-password -s keyring/KS_AGE_KEY > /dev/null 2>&1; then
      merged=$(json_merge "$merged" "{\"device\": {\"name\": \"$(hostname -s)\", \"agePublicKey\": \"$pub\"}}")
      age_note="이 PC 의 키 생성 ($pub)"
    else
      age_note='키 저장 실패'
    fi
  fi
fi

print -r -- "$merged" > "$conf"
print "설정 파일: $conf"
if [[ $manual_shell == true ]]; then
  shell_note="켬 ($zshrc 에 직접 넣은 로드 줄 유지)"
  [[ $shell_on == true ]] || shell_note="$zshrc 에 직접 넣은 로드 줄이 남아 있음. 끄려면 그 줄을 직접 지움"
elif [[ $shell_on == true ]]; then
  shell_note="켬 ($zshrc)"
else
  shell_note=끔
fi
print "셸 연동: $shell_note"
print "동기화 방식: ${method:-none}"
case $method in
  git) print "  저장소: $(json_get "$merged" sync.git.url) ($(json_get "$merged" sync.git.branch)), 인증 항목: $(json_get "$merged" sync.git.credential)" ;;
  folder|gdrive|icloud) print "  폴더: $(json_get "$merged" sync.folder)" ;;
esac
print "자동 동기화: $(json_get "$merged" sync.autoPush)"
print "age 키: $age_note"
