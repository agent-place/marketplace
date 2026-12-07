# 외부 도구 준비 (macOS). settings.sh · sync.sh · gh-login.sh 가 source 한다.
# ks_ensure_age: age · age-keygen 이 있으면 0. 없으면 Homebrew 로 자동 설치해 PATH 에 넣은 뒤 0. Homebrew 없음 · 설치 실패면 1
# ks_ensure_gh:  gh(GitHub CLI) 도 같은 방식. 시험용 환경 변수 KS_GH 에 실행 파일 경로를 주면 그것을 쓴다
# ks_gh:         쓸 gh 경로를 REPLY 에 넣음 (ks_ensure_gh 뒤에 부름)
# ks_git_https_host: https git 주소의 호스트를 REPLY 에 넣음
# ks_github_public: GitHub 저장소가 공개 저장소면 0 (동기화 저장소 공개 차단용)
# ks_device_name: 이 PC 의 기기 이름을 출력 (sync.js 의 deviceInfo 와 같은 값. 메시지에서 "이 PC" 대신 씀)

ks_device_name() {
  local n
  n=$(scutil --get ComputerName 2> /dev/null)
  [[ -n $n ]] || n=$(hostname -s)
  print -r -- "$n"
}

# Homebrew 위치를 REPLY 에 넣음. PATH 에 없으면 기본 설치 위치를 봄
ks_find_brew() {
  REPLY=${commands[brew]:-}
  [[ -n $REPLY ]] && return 0
  local b
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do
    if [[ -x $b ]]; then
      REPLY=$b
      return 0
    fi
  done
  return 1
}

# 명령이 모두 PATH 에 있으면 0
ks_has_all() {
  local c
  for c in "$@"; do
    command -v "$c" > /dev/null || return 1
  done
}

# ks_ensure_brew_pkg <formula> <명령...>: 명령이 모두 있으면 0, 없으면 Homebrew 로 자동 설치
ks_ensure_brew_pkg() {
  local formula=$1
  shift
  ks_has_all "$@" && return 0
  ks_find_brew || return 1
  local brew=$REPLY
  # 이미 설치됐지만 brew 의 bin 이 PATH 밖이면(자동 동기화 등 로그인 셸이 아닌 실행) 앞에 넣기만 함.
  # 이 프로세스와 하위 프로세스(osascript sync.js 등)가 찾게 된다
  path=(${brew:h} $path)
  rehash
  ks_has_all "$@" && return 0
  print "$formula 가 없어 Homebrew 로 설치합니다 (brew install $formula)."
  HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_ENV_HINTS=1 "$brew" install "$formula" > /dev/null 2>&1 || return 1
  rehash
  ks_has_all "$@"
}

ks_ensure_age() {
  ks_ensure_brew_pkg age age age-keygen
}

# ks_ensure_age_key <설정 폴더>: 이 PC 의 동기화 age 키(양자 내성)를 준비한다. settings.sh · sync.sh 가 부른다(ks_ensure_age 뒤에)
#   키가 있으면 그대로, 없으면 만들고, 예전 형식(X25519) 키면 새 키로 바꾼다(예전 키로 암호화된 sync-base.age 도 지움)
#   age 는 양자 내성 키와 예전 X25519 키를 한 파일에 섞어 암호화하지 않으므로 동기화는 양자 내성 키만 쓴다
#   결과: 0 준비됨 · 1 실패. REPLY = 알릴 내용, ks_age_pub = 새로 만든 공개 키(새로 만들었을 때만), ks_age_created = true(만들거나 바꿈) | false
#   비밀 키는 출력하지 않고 키체인 keyring/KS_AGE_KEY 에만 둔다
ks_ensure_age_key() {
  local conf_dir=$1 old_key='' p secret pub replaced=false
  ks_age_pub=''
  ks_age_created=false
  for p in keyring/ aisecrets/ env/; do
    old_key=$(security find-generic-password -s ${p}KS_AGE_KEY -w 2> /dev/null) && break
  done
  if [[ $old_key == AGE-SECRET-KEY-PQ-* ]]; then
    REPLY="$(ks_device_name) 의 동기화 키가 있습니다."
    return 0
  fi
  [[ -n $old_key ]] && replaced=true
  old_key=''
  # age-keygen 은 -pq 없이는 X25519 키를 만든다(age 1.3 도 같음). -pq 를 모르는 1.2 이하는 빈 출력
  secret=$(age-keygen -pq 2> /dev/null | grep '^AGE-SECRET-KEY-PQ-')
  if [[ -z $secret ]] && ks_find_brew; then
    # age 1.2 이하는 양자 내성 키를 만들지 못함. Homebrew 로 올린 뒤 다시 만듦
    print 'age 가 양자 내성 키를 지원하지 않아 Homebrew 로 업그레이드합니다 (brew upgrade age).'
    HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_ENV_HINTS=1 "$REPLY" upgrade age > /dev/null 2>&1
    rehash
    secret=$(age-keygen -pq 2> /dev/null | grep '^AGE-SECRET-KEY-PQ-')
  fi
  pub=$(print -r -- "$secret" | age-keygen -y 2> /dev/null)
  if [[ -z $secret || $pub != age1pq1* ]]; then
    REPLY='age 1.3 이상이 필요합니다 (양자 내성 키). brew upgrade age 로 올린 뒤 다시 실행하십시오.'
    return 1
  fi
  # 예전 키(예전 접두어 포함)를 지운 뒤 새 키 저장
  if $replaced; then
    for p in keyring/ aisecrets/ env/; do
      while security delete-generic-password -s ${p}KS_AGE_KEY > /dev/null 2>&1; do :; done
    done
  fi
  print -r -- "add-generic-password -U -a \"$(hostname -s)\" -s \"keyring/KS_AGE_KEY\" -l \"keyring/KS_AGE_KEY\" -j \"agent-keyring 동기화용 age 비밀 키(양자 내성). 환경 변수 · 동기화 대상 아님\" -w \"$secret\"" | security -i > /dev/null
  if [[ $(security find-generic-password -s keyring/KS_AGE_KEY -w 2> /dev/null) != "$secret" ]]; then
    REPLY='키를 키체인에 저장하지 못했습니다.'
    return 1
  fi
  ks_age_pub=$pub
  ks_age_created=true
  if $replaced; then
    REPLY="$(ks_device_name) 의 동기화 키를 양자 내성 키로 바꿨습니다. 예전 형식 키는 버렸습니다 (${pub[1,16]}…)."
    # 마지막 동기화본(sync-base.age)은 예전 키로 암호화돼 더 읽을 수 없으므로 지움
    rm -f "$conf_dir/sync-base.age"
  else
    REPLY="$(ks_device_name) 의 양자 내성 동기화 키를 만들었습니다 (${pub[1,16]}…)."
  fi
  return 0
}

ks_ensure_gh() {
  [[ -n ${KS_GH:-} ]] && return 0
  ks_ensure_brew_pkg gh gh
}

ks_gh() {
  REPLY=${KS_GH:-${commands[gh]:-}}
  [[ -n $REPLY ]]
}

ks_git_https_host() {
  [[ $1 =~ '^https://([^/@]+@)?([A-Za-z0-9.-]+(:[0-9]+)?)/' ]] || return 1
  REPLY=${match[2]}
}

# GitHub 저장소 주소($1)가 누구나 볼 수 있는 공개 저장소면 0. 비공개 · 없음 · GitHub 아님 · 확인 못 함이면 1.
#   로그인 없이 GitHub API 로 본다(로그인 없이 200 이 오면 공개). <계정>/<저장소> 를 REPLY 에 넣음.
#   시험용 KS_GITHUB_API 로 API 주소를 바꿀 수 있다
ks_github_public() {
  REPLY=''
  [[ $1 =~ '^(https://([^/@]+@)?github\.com/|git@github\.com:|ssh://git@github\.com/)([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)' ]] || return 1
  REPLY=${match[3]}/${match[4]%.git}
  local code
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 -H 'Accept: application/vnd.github+json' "${KS_GITHUB_API:-https://api.github.com}/repos/$REPLY" 2> /dev/null)
  [[ $code == 200 ]]
}
