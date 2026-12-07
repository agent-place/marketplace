#!/bin/zsh
# GitHub 로그인 (macOS). 동기화 git 인증 방식 'gh' 에서 쓴다.
#   이 PC 의 gh 로그인(계정 · 토큰)은 쓰지도 바꾸지도 않는다. agent-keyring 전용 gh 설정 폴더(GH_CONFIG_DIR)에서
#   gh auth login --web (브라우저 OAuth, 일회용 코드 입력)을 진행하고, 받은 토큰을 키체인 keyring/KS_GH_TOKEN
#   (내부 항목, 동기화 · 환경 변수 대상 아님)으로 옮긴 뒤 그 폴더를 지운다. 동기화는 이 항목만 쓴다(git-cred.sh)
#   gh(GitHub CLI)가 없으면 Homebrew 로 자동 설치한다. 토큰은 출력하지 않는다
# 사용: gh-login.sh [--check | --relogin] [호스트]     호스트 기본값 github.com
#   --check 는 확인만(설치 · 로그인 창 없음). --relogin 은 로그인돼 있어도 새로 로그인(계정 바꾸기)
# 출력 마지막 줄: gh=ok user=<계정> | gh=login-needed | gh=missing | gh=timeout | gh=failed
#   기다리는 시간은 KS_GH_LOGIN_TIMEOUT(초, 기본 300)
set -u
dir=${0:A:h}
source "$dir/deps.zsh"
source "$dir/pw.zsh"
check=false
relogin=false
case ${1:-} in
  --check) check=true; shift ;;
  --relogin) relogin=true; shift ;;
esac
host=${1:-github.com}
[[ $host =~ '^[A-Za-z0-9.-]+(:[0-9]+)?$' ]] || { print "호스트 이름이 올바르지 않습니다: $host"; print 'gh=failed'; exit 1; }

token_name=KS_GH_TOKEN
token_memo='agent-keyring GitHub 로그인 토큰 (셋업 창에서 로그인). 환경 변수 · 동기화 대상 아님'
site=https://$host
gh_dir=${XDG_CONFIG_HOME:-$HOME/.config}/agent-keyring/gh-login
# 이 PC 의 gh 설정 · 환경 변수 토큰을 쓰지 않게 함 (이 프로세스에만 적용. 터미널 창 명령에는 GH_CONFIG_DIR 를 직접 넣음)
unset GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN GH_HOST
export GH_CONFIG_DIR=$gh_dir
gh=''
ks_gh && gh=$REPLY
token_var=GH_TOKEN
[[ $host == github.com ]] || token_var=GH_ENTERPRISE_TOKEN

# 저장된 토큰이 이 호스트 것이고 아직 쓸 수 있으면 계정 이름을 REPLY 에. gh 가 없으면 확인 없이 저장된 계정
saved_login() {
  local svc user login
  svc=$(osascript -l JavaScript "$dir/kc.js" svc $token_name 2> /dev/null) || return 1
  [[ $(osascript -l JavaScript "$dir/kc.js" get $token_name site 2> /dev/null) == "$site" ]] || return 1
  user=$(osascript -l JavaScript "$dir/kc.js" get $token_name user 2> /dev/null) || return 1
  if [[ -z $gh ]]; then
    REPLY=$user
    return 0
  fi
  ks_pw_read "$svc" "$user" || return 1
  [[ -n $REPLY ]] || return 1
  # 토큰은 하위 셸의 환경 변수로만 넘김 (명령 인자에 넣지 않음)
  login=$(export "$token_var=$REPLY"; "$gh" api --hostname "$host" user --jq .login 2> /dev/null) || { unset REPLY; return 1; }
  unset REPLY
  [[ -n $login ]] || return 1
  REPLY=$login
}

# 전용 폴더에서 로그인을 마쳤으면 토큰을 keyring/KS_GH_TOKEN 으로 옮기고 폴더를 지움. 옮겼으면 계정 이름을 REPLY 에
#   (기다리는 시간이 지났거나 셋업 창을 닫은 뒤 로그인을 마친 경우도 다음 실행 때 옮긴다)
import_login() {
  local login token
  [[ -n $gh && -d $gh_dir ]] || return 1
  "$gh" auth status --hostname "$host" > /dev/null 2>&1 || return 1
  login=$("$gh" api --hostname "$host" user --jq .login 2> /dev/null)
  [[ $login =~ '^[A-Za-z0-9-]+$' ]] || return 1
  token=$("$gh" auth token --hostname "$host" 2> /dev/null)
  token=${token//[[:space:]]/}
  [[ -n $token ]] || return 1
  # 계정이 바뀌어도 항목이 하나만 남게 예전 항목을 먼저 지움 (키체인은 서비스 · 계정이 같아야 덮어씀)
  ks_pw_delete keyring/$token_name > /dev/null 2>&1
  if ! ks_pw_write keyring/$token_name "$login" "$site" "$token_memo" "$token"; then
    unset token
    print '토큰을 키체인에 저장하지 못했습니다.'
    return 1
  fi
  unset token
  rm -rf "$gh_dir"
  REPLY=$login
}

if import_login && ! $relogin; then
  print "gh=ok user=$REPLY"
  exit 0
fi
if ! $relogin && saved_login; then
  print "gh=ok user=$REPLY"
  exit 0
fi
if $check; then
  [[ -n $gh ]] && print 'gh=login-needed' || print 'gh=missing'
  exit 1
fi

if [[ -z $gh ]]; then
  ks_ensure_gh && ks_gh || { print '실패: GitHub 로그인에 gh 가 필요합니다 (자동 설치 실패). brew install gh 로 설치하거나 셋업에서 토큰 입력을 고르십시오.'; print 'gh=missing'; exit 1; }
  gh=$REPLY
fi

# 터미널 창에서 로그인. 토큰은 전용 폴더 파일에 잠시 두었다가(--insecure-storage) 바로 키체인으로 옮긴다. PC 의 gh 가 쓰는 키체인 항목은 건드리지 않음
#   --git-protocol ssh --skip-ssh-key: git 자격 증명 설정 · SSH 키 질문을 건너뜀(이 PC 의 git 설정을 바꾸지 않음. 토큰만 씀)
#   gh 경로 · 폴더는 작은따옴표로 감싸므로 작은따옴표가 든 경로는 쓰지 않음. 로그인하면 셸을 끝냄
manual="GH_CONFIG_DIR='$gh_dir' gh auth login --hostname $host --git-protocol ssh --skip-ssh-key --web"
if [[ $gh == *\'* || $gh_dir == *\'* ]]; then
  print "gh · 설정 폴더 경로에 ' 가 있어 터미널 창을 열지 못했습니다. 터미널에서 직접 실행하십시오: $manual"
  print 'gh=failed'
  exit 1
fi
rm -rf "$gh_dir"
mkdir -p "$gh_dir"
cmd="GH_CONFIG_DIR='$gh_dir' '$gh' auth login --hostname $host --git-protocol ssh --skip-ssh-key --web --insecure-storage && exit"
if ! osascript -e 'on run argv' -e 'tell application "Terminal"' -e 'activate' -e 'do script (item 1 of argv)' -e 'end tell' -e 'end run' "$cmd" > /dev/null 2>&1; then
  print "터미널 창을 열지 못했습니다. 터미널에서 직접 실행하십시오: $manual"
  print 'gh=failed'
  exit 1
fi
print "터미널 창에서 GitHub 로그인을 진행합니다. Enter 로 브라우저를 열고, 창에 나온 일회용 코드를 입력해 승인하십시오."
timeout=${KS_GH_LOGIN_TIMEOUT:-300}
for (( waited = 0; waited < timeout; waited += 3 )); do
  sleep 3
  if import_login; then
    print "gh=ok user=$REPLY"
    exit 0
  fi
done
print "로그인을 ${timeout}초 안에 마치지 못했습니다. 로그인을 마친 뒤 다시 실행하십시오."
print 'gh=timeout'
exit 1
