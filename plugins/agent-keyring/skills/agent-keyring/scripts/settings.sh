#!/bin/zsh
# agent-keyring 셋업 (macOS). 셋업 창(setup.js)을 띄워 고른 내용을 적용한다.
#   - 설정 파일(비밀 없음): ${XDG_CONFIG_HOME:-~/.config}/agent-keyring/config.json
#   - 2.2.0 부터 셸 연동(셸 시작 때 모든 항목을 환경 변수로 올림)이 없다. 2.1.x 이하가 ~/.zshrc 에 넣은
#     표시 블록(>>> agent-keyring >>> ~ <<< agent-keyring <<<)이 있으면 지운다. 표시 블록 밖에 직접 넣은 로드 줄은 건드리지 않고 알린다
#   - 동기화를 켜면 age 가 없을 때 Homebrew 로 설치하고, 이 PC 의 age 키를 만들어 비밀 키는 키체인 keyring/KS_AGE_KEY 에, 공개 키는 설정 파일에 둠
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
source "$dir/deps.zsh"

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
  detected=$(osascript -l JavaScript -e 'function run(a) { return JSON.stringify({ gdrive: a[0] ? a[0] + "/agent-keyring" : "", icloud: a[1] ? a[1] + "/agent-keyring" : "", age: a[2] === "true" }); }' "${gdrive[1]:-}" "${icloud[1]:-}" "$has_age")
  chosen=$(osascript -l JavaScript "$dir/setup.js" "$current" "$names" "$detected" 2>/dev/null) || { print "취소됨"; exit 1; }
fi

mkdir -p "$conf_dir"
merged=$(json_merge "$current" "$chosen")
# 2.1.x 이하의 셸 연동 설정 값은 더 쓰지 않음
merged=$(osascript -l JavaScript -e 'function run(a) { const c = JSON.parse(a[0] || "{}"); delete c.shell; return JSON.stringify(c, null, 2); }' "$merged")

# 2.1.x 이하가 넣은 셸 연동 표시 블록을 지움. 표시 블록 밖에 직접 넣은 로드 줄은 건드리지 않고 알림
shell_removed=false
manual_shell=false
if [[ -f $zshrc ]]; then
  for pair in "$begin|$end" "$old_begin|$old_end"; do
    b=${pair%%|*}; e=${pair#*|}
    if grep -qF "$b" "$zshrc"; then
      sed -i '' "/^$b\$/,/^$e\$/d" "$zshrc"
      perl -0pi -e 's/\n+\z/\n/' "$zshrc"   # 블록을 빼며 남은 끝 빈 줄 정리
      shell_removed=true
    fi
  done
  grep -qE '(agent-keyring|keychain-secrets)/.*load-env\.zsh' "$zshrc" && manual_shell=true
fi

# 동기화를 켰으면 age 준비(없으면 Homebrew 로 설치)와 이 PC 의 age 키
method=$(json_get "$merged" sync.method)
age_note='필요 없음'
if [[ $method != none && -n $method ]]; then
  age_installed=false
  if ! command -v age > /dev/null || ! command -v age-keygen > /dev/null; then
    ks_ensure_age && age_installed=true
  fi
  if ! command -v age-keygen > /dev/null; then
    age_note='age 자동 설치 실패(Homebrew 없음 등). brew install age 로 직접 설치한 뒤 셋업을 다시 실행'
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
  [[ $age_installed == true ]] && age_note="age 설치함. $age_note"
fi

print -r -- "$merged" > "$conf"

# git 인증이 GitHub 로그인(gh)이면 gh 를 준비하고, 로그인돼 있지 않으면 터미널 창에서 로그인(브라우저 OAuth)
auth=$(json_get "$merged" sync.git.auth)
[[ -n $auth ]] || { [[ -n $(json_get "$merged" sync.git.credential) ]] && auth=keyring || auth=system; }
gh_note=''
if [[ $method == git && $auth == gh ]]; then
  if ks_git_https_host "$(json_get "$merged" sync.git.url)"; then
    gh_out=$(zsh "$dir/gh-login.sh" "$REPLY")
    print -r -- "${gh_out%$'\n'*}" | grep -v '^gh='
    gh_note=${gh_out##*$'\n'}
  else
    gh_note='저장소 주소가 https 가 아님. GitHub 로그인(gh) 방식은 https://github.com/<계정>/<저장소>.git 형식만 씀'
  fi
fi

print "설정 파일: $conf"
[[ $shell_removed == true ]] && print "셸 연동 블록 지움: $zshrc (2.2.0 부터 비밀 값은 필요한 명령에만 넣음)"
[[ $manual_shell == true ]] && print "직접 넣은 로드 줄이 남아 있음: $zshrc (2.2.0 부터 아무것도 하지 않으니 지워도 됨)"
print "동기화 방식: ${method:-none}"
case $method in
  git)
    print "  저장소: $(json_get "$merged" sync.git.url) ($(json_get "$merged" sync.git.branch))"
    case $auth in
      gh) print "  인증: GitHub 로그인 (gh) — ${gh_note:-확인 안 됨}" ;;
      keyring) print "  인증: keyring/ 항목 $(json_get "$merged" sync.git.credential)" ;;
      *) print '  인증: 이 PC 의 git 설정' ;;
    esac
    ;;
  folder|gdrive|icloud) print "  폴더: $(json_get "$merged" sync.folder)" ;;
esac
print "자동 동기화: $(json_get "$merged" sync.autoPush)"
print "age 키: $age_note"
