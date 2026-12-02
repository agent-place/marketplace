#!/bin/zsh
# agent-keyring 셋업 (macOS). 셋업 창(setup.js)을 띄워 고른 내용을 적용한다.
#   - 설정 파일(비밀 없음): ${XDG_CONFIG_HOME:-~/.config}/agent-keyring/config.json
#   - 2.2.0 부터 셸 연동(셸 시작 때 모든 항목을 환경 변수로 올림)이 없다. ~/.zshrc 는 고치지 않는다.
#     2.1.x 이하가 넣은 셸 연동 코드가 남아 있으면 clean-shell.sh --check 결과로 알리기만 한다(지우기 · 백업 여부는 사용자에게 물어 clean-shell.sh 로)
#   - 동기화를 켜면 age 가 없을 때 Homebrew 로 자동 설치하고, 이 PC 의 age 키(양자 내성. age 1.3 이상, 낮으면 brew upgrade)를 만들어
#     비밀 키는 키체인 keyring/KS_AGE_KEY 에, 공개 키는 설정 파일에 둠. 예전 형식(X25519) 키가 있으면 새 키로 바꿈
#   - git 인증: GitHub 로그인(창의 로그인 버튼 또는 저장할 때. gh 가 없으면 Homebrew 로 자동 설치 → 로그인) · 토큰 입력(창에서 받은 토큰을 키체인 keyring/KS_GIT_TOKEN 에 저장.
#     내부 항목이라 동기화 · 환경 변수 대상이 아님)
#   - 창의 '동기화' 버튼: 저장한 뒤 바로 동기화(sync.sh)하고 그 결과도 출력
# 사용: settings.sh   (설정은 셋업 창에서만 바꾼다. 창 없이 동기화 위치를 바꾸는 경로는 두지 않음)
# 출력: 적용한 설정 요약(동기화 버튼이면 그 뒤에 동기화 결과). 비밀 키 · 토큰은 출력하지 않는다. 취소하면 종료 코드 1
set -u
dir=${0:A:h}
conf_dir=${XDG_CONFIG_HOME:-$HOME/.config}/agent-keyring
# 예전 이름(keychain-secrets)의 설정 폴더만 있으면 새 이름으로 옮김 (설정 · 동기화 기준 파일 유지)
[[ ! -e $conf_dir && -d ${conf_dir:h}/keychain-secrets ]] && mv "${conf_dir:h}/keychain-secrets" "$conf_dir"
conf=$conf_dir/config.json
zshrc=${ZDOTDIR:-$HOME}/.zshrc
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

# 설정은 사용자가 셋업 창에서 고른 값만 쓴다. 예전의 창 없는 경로(KS_SETUP_JSON)는 에이전트가 속으면
# 사용자 확인 없이 동기화 위치를 바꿔 비밀 값이 새 나갈 수 있어 없앴다
{
  names=$(KS_NOTICE=0 osascript -l JavaScript "$dir/kc.js" list 2>/dev/null | cut -f1 | tr '\n' '\t')
  gdrive=( ~/Library/CloudStorage/GoogleDrive-*/(My\ Drive|내\ 드라이브)(N/) )
  icloud=( ~/Library/Mobile\ Documents/com~apple~CloudDocs(N/) )
  has_age=false
  command -v age > /dev/null && command -v age-keygen > /dev/null && has_age=true
  # 이미 저장된 git 토큰이 있으면 창에서 '저장됨' 으로 보이고 사용자 이름을 채움 (토큰 값은 읽지 않음)
  token_saved=false
  token_user=$(osascript -l JavaScript "$dir/kc.js" get KS_GIT_TOKEN user 2> /dev/null) && token_saved=true
  detected=$(osascript -l JavaScript -e 'function run(a) { return JSON.stringify({ gdrive: a[0] ? a[0] + "/agent-keyring" : "", icloud: a[1] ? a[1] + "/agent-keyring" : "", age: a[2] === "true", tokenSaved: a[3] === "true", tokenUser: a[4] }); }' "${gdrive[1]:-}" "${icloud[1]:-}" "$has_age" "$token_saved" "$token_user")
  chosen=$(osascript -l JavaScript "$dir/setup.js" "$current" "$names" "$detected" "$dir" 2>/dev/null) || { print "취소됨"; exit 1; }
}
# 둘째 줄은 새로 입력한 토큰. 셸 변수로만 다루고 명령 인자 · 출력에 넣지 않는다
new_token=''
if [[ $chosen == *$'\n'* ]]; then
  new_token=${chosen#*$'\n'}
  chosen=${chosen%%$'\n'*}
fi
action=$(json_get "$chosen" _action)
chosen_token_user=$(json_get "$chosen" _tokenUser)
gh_login_started=$(json_get "$chosen" _ghLogin)

mkdir -p "$conf_dir"
merged=$(json_merge "$current" "$chosen")
# 2.1.x 이하의 셸 연동 설정 값은 더 쓰지 않음. 창이 넘긴 _ 로 시작하는 값(동작 · 토큰 사용자 이름)은 설정 파일에 남기지 않음
merged=$(osascript -l JavaScript -e 'function run(a) { const c = JSON.parse(a[0] || "{}"); delete c.shell; for (const k of Object.keys(c)) { if (k.startsWith("_")) delete c[k]; } return JSON.stringify(c, null, 2); }' "$merged")

# 2.1.x 이하가 남긴 셸 연동 코드는 고치지 않고 알리기만 함 (지우기 · 백업 여부는 사용자가 정해 clean-shell.sh 로)
shell_check=$(zsh "$dir/clean-shell.sh" --check)

# 동기화를 켰으면 age 준비(없으면 Homebrew 로 자동 설치)와 이 PC 의 age 키
method=$(json_get "$merged" sync.method)
age_note='필요 없음'
if [[ $method != none && -n $method ]]; then
  age_installed=false
  if ! command -v age > /dev/null || ! command -v age-keygen > /dev/null; then
    ks_ensure_age && age_installed=true
  fi
  if ! command -v age-keygen > /dev/null; then
    age_note='age 가 없음 (자동 설치 실패). brew install age 로 설치한 뒤 셋업을 다시 실행'
  else
    # 동기화 age 키는 양자 내성 키(ML-KEM-768 + X25519, age 1.3 이상)만 쓴다. age 는 양자 내성 키와 예전 X25519 키를
    # 한 파일에 섞어 암호화하지 않으므로, 이 PC 에 예전 형식 키가 있으면 새 키로 바꾼다
    old_key=''
    for p in keyring/ aisecrets/ env/; do
      old_key=$(security find-generic-password -s ${p}KS_AGE_KEY -w 2> /dev/null) && break
    done
    if [[ $old_key == AGE-SECRET-KEY-PQ-* ]]; then
      age_note='이 PC 의 키 있음'
    else
      replaced=false
      [[ -n $old_key ]] && replaced=true
      secret=$(age-keygen 2>/dev/null | grep '^AGE-SECRET-KEY-PQ-')
      if [[ -z $secret ]] && ks_find_brew; then
        # age 1.2 이하는 양자 내성 키를 만들지 못함. Homebrew 로 올린 뒤 다시 만듦
        print 'age 가 양자 내성 키를 지원하지 않아 Homebrew 로 업그레이드 (brew upgrade age)'
        HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_ENV_HINTS=1 "$REPLY" upgrade age > /dev/null 2>&1
        rehash
        secret=$(age-keygen 2>/dev/null | grep '^AGE-SECRET-KEY-PQ-')
      fi
      pub=$(print -r -- "$secret" | age-keygen -y 2>/dev/null)
      if [[ -z $secret || $pub != age1pq1* ]]; then
        age_note='age 1.3 이상이 필요함 (양자 내성 키). brew upgrade age 로 올린 뒤 셋업을 다시 실행'
      else
        # 예전 키(예전 접두어 포함)를 지운 뒤 새 키 저장
        if $replaced; then
          for p in keyring/ aisecrets/ env/; do
            while security delete-generic-password -s ${p}KS_AGE_KEY > /dev/null 2>&1; do :; done
          done
        fi
        print -r -- "add-generic-password -U -a \"$(hostname -s)\" -s \"keyring/KS_AGE_KEY\" -l \"keyring/KS_AGE_KEY\" -j \"agent-keyring 동기화용 age 비밀 키(양자 내성). 환경 변수 · 동기화 대상 아님\" -w \"$secret\"" | security -i > /dev/null
        if [[ $(security find-generic-password -s keyring/KS_AGE_KEY -w 2> /dev/null) == "$secret" ]]; then
          merged=$(json_merge "$merged" "{\"device\": {\"name\": \"$(hostname -s)\", \"agePublicKey\": \"$pub\"}}")
          $replaced && age_note="이 PC 의 양자 내성 키로 바꿈 (예전 형식 키 버림) (${pub[1,16]}…)" || age_note="이 PC 의 양자 내성 키 생성 (${pub[1,16]}…)"
          # 마지막 동기화본(sync-base.age)은 예전 키로 암호화돼 더 읽을 수 없으므로 지움
          $replaced && rm -f "$conf_dir/sync-base.age"
        else
          age_note='키 저장 실패'
        fi
      fi
      unset secret old_key
    fi
  fi
  [[ $age_installed == true ]] && age_note="age 설치함. $age_note"
fi

print -r -- "$merged" > "$conf"

auth=$(json_get "$merged" sync.git.auth)
[[ -n $auth ]] || { [[ -n $(json_get "$merged" sync.git.credential) ]] && auth=keyring || auth=system; }

# 토큰 입력: 새 토큰이면 저장, 토큰은 그대로인데 사용자 이름만 바꿨으면 다시 저장 (값은 출력하지 않음)
token_note=''
if [[ $method == git && $auth == token ]]; then
  source "$dir/pw.zsh"
  token_site=$(json_get "$merged" sync.git.url)
  [[ $token_site == *[$'\r\n']* || ${#token_site} -gt 256 ]] && token_site=''
  token_memo='agent-keyring git 동기화 토큰. 환경 변수 · 동기화 대상 아님'
  if [[ -n $new_token ]]; then
    if ks_pw_write keyring/KS_GIT_TOKEN "$chosen_token_user" "$token_site" "$token_memo" "$new_token"; then
      token_note='새 토큰 저장함'
    else
      token_note='토큰 저장 실패. 셋업을 다시 실행'
    fi
  elif [[ $token_saved == true && $chosen_token_user != "$token_user" ]] && ks_pw_read keyring/KS_GIT_TOKEN; then
    ks_pw_write keyring/KS_GIT_TOKEN "$chosen_token_user" "$token_site" "$token_memo" "$REPLY" && token_note='저장된 토큰 사용 · 사용자 이름 바꿈' || token_note='사용자 이름 바꾸기 실패'
    unset REPLY
  else
    token_note='저장된 토큰 사용'
  fi
fi
unset new_token

# git 인증이 GitHub 로그인(gh)이면 gh 를 준비하고, 로그인돼 있지 않으면 터미널 창에서 로그인(브라우저 OAuth).
# 창에서 로그인 버튼을 이미 눌렀으면 로그인 창이 또 뜨지 않게 확인만 함
gh_note=''
if [[ $method == git && $auth == gh ]]; then
  if ks_git_https_host "$(json_get "$merged" sync.git.url)"; then
    if [[ $gh_login_started == true ]]; then
      gh_out=$(zsh "$dir/gh-login.sh" --check "$REPLY")
    else
      gh_out=$(zsh "$dir/gh-login.sh" "$REPLY")
    fi
    print -r -- "${gh_out%$'\n'*}" | grep -v '^gh='
    gh_note=${gh_out##*$'\n'}
  else
    gh_note='저장소 주소가 https 가 아님. GitHub 로그인(gh) 방식은 https://github.com/<계정>/<저장소>.git 형식만 씀'
  fi
fi

print "설정 파일: $conf"
if [[ ${shell_check%%$'\n'*} != shell=clean ]]; then
  print -r -- "${shell_check#*$'\n'}"
fi
print "동기화 방식: ${method:-none}"
case $method in
  git)
    print "  저장소: $(json_get "$merged" sync.git.url) ($(json_get "$merged" sync.git.branch))"
    ks_github_public "$(json_get "$merged" sync.git.url)" && print "  경고: $REPLY 는 공개 저장소임. 비공개로 바꾸기 전에는 동기화가 멈춘다"
    case $auth in
      gh) print "  인증: GitHub 로그인 (gh) — ${gh_note:-확인 안 됨}" ;;
      token) print "  인증: 토큰 (keyring/KS_GIT_TOKEN, 사용자 이름 $chosen_token_user) — $token_note" ;;
      keyring) print "  인증: keyring/ 항목 $(json_get "$merged" sync.git.credential) (예전 방식. 셋업에서 토큰을 입력하면 바뀜)" ;;
      *) print '  인증: 이 PC 의 git 설정 (예전 방식. 셋업에서 GitHub 로그인 또는 토큰 입력으로 바꾸기를 권함)' ;;
    esac
    ;;
  folder|gdrive|icloud) print "  폴더: $(json_get "$merged" sync.folder)" ;;
esac
print "자동 동기화: $(json_get "$merged" sync.autoPush)"
print "age 키: $age_note"

# 창에서 '동기화' 를 눌렀으면 저장한 설정으로 바로 동기화
if [[ $action == sync ]]; then
  print '== 동기화 =='
  zsh "$dir/sync.sh"
  exit $?
fi
