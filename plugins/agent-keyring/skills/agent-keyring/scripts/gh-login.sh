#!/bin/zsh
# GitHub 로그인 (macOS). 동기화 git 인증 방식 'gh' 에서 쓴다.
#   gh(GitHub CLI) 가 없으면 Homebrew 로 설치하고, 로그인돼 있지 않으면 터미널 창을 열어
#   gh auth login --web (브라우저 OAuth, 일회용 코드 입력) 을 실행한 뒤 로그인될 때까지 기다린다.
#   토큰은 gh 가 자기 저장소(키체인)에 둔다. 이 스크립트는 토큰을 읽거나 출력하지 않는다
# 사용: gh-login.sh [--check] [호스트]     호스트 기본값 github.com. --check 는 확인만(설치 · 로그인 창 없음)
# 출력 마지막 줄: gh=ok user=<계정> | gh=login-needed | gh=missing | gh=timeout | gh=failed
#   기다리는 시간은 KS_GH_LOGIN_TIMEOUT(초, 기본 300)
set -u
dir=${0:A:h}
source "$dir/deps.zsh"
check=false
if [[ ${1:-} == --check ]]; then
  check=true
  shift
fi
host=${1:-github.com}
[[ $host =~ '^[A-Za-z0-9.-]+(:[0-9]+)?$' ]] || { print "호스트 이름이 올바르지 않음: $host"; print 'gh=failed'; exit 1; }

if ! ks_gh; then
  if $check; then
    print 'gh=missing'
    exit 1
  fi
  ks_ensure_gh && ks_gh || { print '실패: gh 가 없고 자동 설치에 실패(Homebrew 없음 등). brew install gh 로 직접 설치'; print 'gh=missing'; exit 1; }
fi
gh=$REPLY

logged_in() {
  "$gh" auth status --hostname "$host" > /dev/null 2>&1
}
report_ok() {
  print "gh=ok user=$("$gh" api --hostname "$host" user --jq .login 2> /dev/null)"
}

if logged_in; then
  report_ok
  exit 0
fi
if $check; then
  print 'gh=login-needed'
  exit 1
fi

# 터미널 창에서 실행할 명령. gh 경로는 작은따옴표로 감싸므로 작은따옴표가 든 경로는 쓰지 않음
manual="gh auth login --hostname $host --git-protocol https --web"
if [[ $gh == *\'* ]]; then
  print "gh 경로에 ' 가 있어 터미널 창을 열지 못함. 터미널에서 직접 실행: $manual"
  print 'gh=failed'
  exit 1
fi
cmd="'$gh' auth login --hostname $host --git-protocol https --web"
if ! osascript -e 'on run argv' -e 'tell application "Terminal"' -e 'activate' -e 'do script (item 1 of argv)' -e 'end tell' -e 'end run' "$cmd" > /dev/null 2>&1; then
  print "터미널 창을 열지 못함. 터미널에서 직접 실행: $manual"
  print 'gh=failed'
  exit 1
fi
print "터미널 창에서 GitHub 로그인을 진행: Enter 로 브라우저를 열고, 창에 나온 일회용 코드를 입력해 승인한다"
print "  'Authenticate Git with your GitHub credentials?' 질문은 어느 쪽이든 동기화에 영향 없음 (n: 전역 git 설정을 바꾸지 않음)"
timeout=${KS_GH_LOGIN_TIMEOUT:-300}
for (( waited = 0; waited < timeout; waited += 3 )); do
  sleep 3
  if logged_in; then
    report_ok
    exit 0
  fi
done
print "로그인을 ${timeout}초 안에 마치지 못함. 로그인을 마친 뒤 다시 실행"
print 'gh=timeout'
exit 1
