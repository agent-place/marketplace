# 외부 도구 준비 (macOS). settings.sh · sync.sh · gh-login.sh 가 source 한다.
# ks_ensure_age: age · age-keygen 이 있으면 0. 없으면 Homebrew 로 설치(묻지 않음)하고 PATH 에 넣은 뒤 0, Homebrew 가 없거나 실패하면 1
# ks_ensure_gh:  gh(GitHub CLI) 도 같은 방식. 시험용 환경 변수 KS_GH 에 실행 파일 경로를 주면 그것을 쓴다
# ks_gh:         쓸 gh 경로를 REPLY 에 넣음 (ks_ensure_gh 뒤에 부름)
# ks_git_https_host: https git 주소의 호스트를 REPLY 에 넣음
# ks_github_public: GitHub 저장소가 공개 저장소면 0 (동기화 저장소 공개 차단용)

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

# ks_ensure_brew_pkg <formula> <명령...>: 명령이 모두 있으면 0, 없으면 Homebrew 로 설치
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
  print "$formula 가 없어 Homebrew 로 설치 (brew install $formula)"
  HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_ENV_HINTS=1 "$brew" install "$formula" > /dev/null 2>&1 || return 1
  rehash
  ks_has_all "$@"
}

ks_ensure_age() {
  ks_ensure_brew_pkg age age age-keygen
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
