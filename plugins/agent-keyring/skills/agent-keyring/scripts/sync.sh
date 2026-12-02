#!/bin/zsh
# agent-keyring 동기화 (macOS). 셋업에서 고른 방식으로 키체인 keyring/ 항목을 다른 PC 와 맞춘다.
#   git: ${XDG_CONFIG_HOME:-~/.config}/agent-keyring/sync-repo 에 저장소 브랜치를 받아 병합 후 올림. 인증은 셋업에서 고른 방식(gh 로그인 · 토큰 입력(keyring/KS_GIT_TOKEN). 예전 설정의 keyring/ 항목 · 이 PC 의 git 설정도 읽음)
#   folder: 셋업에서 고른 폴더(구글 드라이브 · iCloud Drive 데스크톱 앱이 동기화)에 바로 씀. 예전 값 gdrive · icloud 도 같게 처리
# 병합 기준(base)은 올리기에 성공한 뒤에만 갱신한다. 실패한 동기화가 다음 동기화를 되돌리지 않게 하기 위함
# 사용: sync.sh                          동기화
#       sync.sh --approve <키|이름>       승인을 기다리는 새 PC 를 승인하고 동기화 (공개 키 전체 · 앞부분(age1 포함 10자 이상) · 기기 이름)
#       sync.sh --remove <키|이름>        PC 승인 취소(recipients.txt 에서도 지움)하고 동기화
#   --approve · --remove 는 여러 번 · 쉼표로 여럿 줄 수 있다. 사용자가 PC 정보를 보고 확인한 뒤에만 쓴다
#   (시험용 환경 변수 KS_SYNC_FILTER 는 sync.js 로 넘어감)
# 출력: 항목별 처리 요약. 값은 출력하지 않는다
set -u
dir=${0:A:h}
# 승인 · 승인 취소 인자는 sync.js 로 --approve=<값> 형태로 넘김
js_args=()
while (( $# )); do
  case $1 in
    --approve|--remove)
      (( $# >= 2 )) || { print '사용: sync.sh [--approve <키|이름>] [--remove <키|이름>]'; exit 2; }
      js_args+=("$1=$2")
      shift 2
      ;;
    --approve=*|--remove=*)
      js_args+=("$1")
      shift
      ;;
    *)
      print "모르는 인자: $1"
      exit 2
      ;;
  esac
done
conf_dir=${XDG_CONFIG_HOME:-$HOME/.config}/agent-keyring
# 예전 이름(keychain-secrets)의 설정 폴더만 있으면 새 이름으로 옮김 (설정 · 동기화 기준 파일 유지)
[[ ! -e $conf_dir && -d ${conf_dir:h}/keychain-secrets ]] && mv "${conf_dir:h}/keychain-secrets" "$conf_dir"
conf=$conf_dir/config.json
base=$conf_dir/sync-base.age

json_get() {
  osascript -l JavaScript -e 'function run(a) { let v = JSON.parse(a[0] || "{}"); for (const k of a[1].split(".")) { v = (v || {})[k]; } return v === undefined || v === null ? "" : String(v); }' "$1" "$2"
}

[[ -r $conf ]] || { print "설정 파일 없음. 셋업을 먼저 실행"; exit 1; }
cfg=$(<"$conf")

# 같은 PC 에서 동기화가 겹치지 않게 잠금 (자동 동기화 + 직접 동기화). 60초 기다려도 안 풀리면 멈춤
lock=$conf_dir/sync.lock
for i in {1..60}; do
  mkdir "$lock" 2> /dev/null && break
  (( i == 60 )) && { print "다른 동기화가 진행 중 ($lock). 끝난 뒤 다시 실행"; exit 1; }
  sleep 1
done
trap 'rmdir "$lock" 2> /dev/null' EXIT
method=$(json_get "$cfg" sync.method)

# 동기화를 켰으면 age 가 필요. 없으면 Homebrew 로 자동 설치
if [[ -n $method && $method != none ]]; then
  source "$dir/deps.zsh"
  ks_ensure_age || { print '실패: 동기화에 age 가 필요함 (자동 설치 실패). brew install age 로 설치한 뒤 다시 동기화'; exit 1; }
fi

# 병합 엔진 실행. 새 base 는 $base.new 에 쓰고, 올리기 성공 뒤 제자리로 옮김
merge() {
  rm -f "$base.new"
  [[ -f $base ]] && cp -p "$base" "$base.new"
  osascript -l JavaScript "$dir/sync.js" "$1" "$base.new" "${js_args[@]}"
}

commit_base() {
  [[ -f $base.new ]] && mv -f "$base.new" "$base"
}

case $method in
  ''|none)
    print '동기화 꺼짐. 셋업에서 방식을 고름'
    exit 0
    ;;
  folder|gdrive|icloud)
    folder=$(json_get "$cfg" sync.folder)
    [[ -n $folder ]] || { print '동기화 폴더가 비어 있음. 셋업에서 고름'; exit 1; }
    mkdir -p "$folder"
    merge "$folder" || exit 1
    commit_base
    ;;
  git)
    url=$(json_get "$cfg" sync.git.url)
    branch=$(json_get "$cfg" sync.git.branch)
    cred=$(json_get "$cfg" sync.git.credential)
    # 인증 방식: gh(GitHub 로그인) · token(셋업에서 입력한 토큰, keyring/KS_GIT_TOKEN).
    #   예전 설정: keyring(사용자가 고른 keyring/ 항목) · system(이 PC 의 git 설정). auth 가 없으면 인증 항목이 있을 때 keyring
    auth=$(json_get "$cfg" sync.git.auth)
    [[ -n $auth ]] || { [[ -n $cred ]] && auth=keyring || auth=system; }
    [[ -n $url ]] || { print 'git 저장소 주소가 비어 있음. 셋업에서 고름'; exit 1; }
    # 공개 저장소면 올리지 않음. 암호문이어도 누구나 받아 가 두고두고 풀어 볼 수 있고, 지워도 기록 · 포크에 남는다
    if ks_github_public "$url"; then
      print "실패: 동기화 저장소 $REPLY 가 공개 저장소임. 비공개로 바꾼 뒤 동기화 (GitHub 저장소 Settings → General → Danger Zone → Change visibility)"
      exit 1
    fi
    repo=$conf_dir/sync-repo
    git_c=(git -C "$repo")
    case $auth in
      token|keyring|gh)
        if [[ $auth == token ]]; then
          cred=KS_GIT_TOKEN
          osascript -l JavaScript "$dir/kc.js" svc "$cred" > /dev/null 2>&1 || { print 'git 토큰 없음. 셋업에서 토큰을 입력'; exit 1; }
        elif [[ $auth == gh ]]; then
          # 셋업 창에서 로그인한 계정의 토큰(keyring/KS_GH_TOKEN)만 쓴다. 이 PC 의 gh 로그인은 쓰지 않음.
          # 동기화(자동 동기화 포함)에서는 로그인 창을 띄우지 않음. 로그인은 셋업 창 · gh-login.sh 에서
          ks_git_https_host "$url" || { print "GitHub 로그인(gh) 방식은 https 주소만 씀 (예: https://github.com/<계정>/<저장소>.git): $url"; exit 1; }
          cred=KS_GH_TOKEN
          [[ $(osascript -l JavaScript "$dir/kc.js" get "$cred" site 2> /dev/null) == "https://$REPLY" ]] || { print "GitHub 로그인 필요 ($REPLY). 셋업 창에서 로그인"; exit 1; }
        fi
        [[ -n $cred ]] || { print 'git 인증 항목이 비어 있음. 셋업에서 고름'; exit 1; }
        # 인증 항목 이름 · 도우미 경로는 git 이 셸로 실행하는 명령 문자열에 들어가므로 규칙에 맞는지 먼저 확인
        [[ $cred =~ '^[A-Z0-9_]+$' ]] || { print "인증 항목 이름이 규칙에 맞지 않음: $cred"; exit 1; }
        osascript -l JavaScript "$dir/kc.js" svc "$cred" > /dev/null 2>&1 || { print "인증 항목 없음: keyring/$cred"; exit 1; }
        [[ $dir != *\'* ]] || { print "스킬 경로에 ' 가 있어 git 인증 도우미를 등록하지 못함: $dir"; exit 1; }
        # 토큰은 git 이 요청할 때 git-cred.sh 가 키체인에서 읽어 줌. 사용자 이름 · 토큰은 명령 문자열에 넣지 않음. 다른 자격 증명 도우미는 쓰지 않음
        git_c+=(-c credential.helper= -c "credential.helper=!'$dir/git-cred.sh' $cred")
        ;;
      system) ;;
      *)
        print "알 수 없는 git 인증 방식: $auth"
        exit 1
        ;;
    esac
    if [[ ! -d $repo/.git ]]; then
      mkdir -p "$repo"
      git -C "$repo" init -q
      git -C "$repo" remote add origin "$url"
      git -C "$repo" config user.name agent-keyring
      git -C "$repo" config user.email "agent-keyring@$(hostname -s)"
    fi
    git -C "$repo" remote set-url origin "$url"
    # macOS · Windows 가 같은 저장소를 쓰므로 PC 의 전역 git 설정과 상관없이 파일을 바이트 그대로 주고받게 고정
    #   줄바꿈 변환 끔(암호문 손상 방지) · 실행 권한 비트 무시 · 한글 파일 이름 그대로 · 커밋 서명 끔(백그라운드에서 서명 창 · 실패 방지)
    for kv in core.autocrlf=false core.eol=lf core.safecrlf=false core.filemode=false core.quotepath=false \
      core.precomposeunicode=true commit.gpgsign=false; do
      git -C "$repo" config "${kv%%=*}" "${kv#*=}"
    done
    for attempt in 1 2; do
      if GIT_TERMINAL_PROMPT=0 $git_c ls-remote --exit-code --heads origin "$branch" > /dev/null 2>&1; then
        GIT_TERMINAL_PROMPT=0 $git_c fetch -q origin "$branch" || { print 'git 받기 실패'; exit 1; }
        $git_c checkout -q -B "$branch" FETCH_HEAD
        $git_c reset -q --hard FETCH_HEAD
      elif [[ -z $($git_c rev-parse --verify -q HEAD 2> /dev/null) ]]; then
        $git_c checkout -q --orphan "$branch"
      fi
      merge "$repo" || exit 1
      $git_c add -A
      if $git_c diff --cached --quiet; then
        commit_base
        break
      fi
      $git_c commit -q --no-verify -m "sync: $(hostname -s) $(date -u +%Y-%m-%dT%H:%M:%SZ)"
      if GIT_TERMINAL_PROMPT=0 $git_c push -q --no-verify origin "HEAD:refs/heads/$branch" 2> /dev/null; then
        commit_base
        break
      fi
      # 그사이 다른 PC 가 올렸으면 다시 받아 병합
      rm -f "$base.new"
      if (( attempt == 2 )); then
        print 'git 올리기 실패. 권한 · 네트워크 확인 후 다시 동기화'
        exit 1
      fi
    done
    ;;
  *)
    print "알 수 없는 동기화 방식: $method"
    exit 1
    ;;
esac
print '동기화 완료'
