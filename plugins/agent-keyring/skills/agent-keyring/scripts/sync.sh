#!/bin/zsh
# agent-keyring 동기화 (macOS). 셋업에서 고른 방식으로 키체인 keyring/ 항목을 다른 PC 와 맞춘다.
#   git: ${XDG_CONFIG_HOME:-~/.config}/agent-keyring/sync-repo 에 저장소 브랜치를 받아 병합 후 올림. 인증은 셋업에서 고른 방식(gh 로그인 · 토큰 입력(keyring/KS_GIT_TOKEN). 예전 설정의 keyring/ 항목 · 이 PC 의 git 설정도 읽음)
#   folder: 셋업에서 고른 폴더(구글 드라이브 · iCloud Drive 데스크톱 앱이 동기화)에 바로 씀. 예전 값 gdrive · icloud 도 같게 처리
# 병합 기준(base)은 올리기에 성공한 뒤에만 갱신한다. 실패한 동기화가 다음 동기화를 되돌리지 않게 하기 위함
# 사용: sync.sh                          동기화
#       sync.sh --approve <키|이름>       승인을 기다리는 새 PC 를 승인하고 동기화 (공개 키 전체 · 앞부분(age1 포함 10자 이상) · 기기 이름)
#       sync.sh --remove <키|이름>        PC 승인 취소(recipients.txt 에서도 지움)하고 동기화
#   --approve · --remove 는 여러 번 · 쉼표로 여럿 줄 수 있다. 사용자가 PC 정보를 보고 확인한 뒤에만 쓴다
#       sync.sh --notice                  목록(kc.js list)이 부른다. 마지막 동기화 결과에서 알릴 것(실패 · 승인 대기 · 승인 요청)을
#                                          [agent-keyring 알림] 줄로 낸다. 동기화는 시작하지 않음
#       sync.sh --pull list|miss          자동 받기. 목록(list) · 찾는 항목이 없을 때(miss: 거른 목록이 비었음 · with-keyring.sh 의 없는 항목)
#                                          부른다. 자동 동기화가 켜져 있고, 진행 중인 동기화가 없고, 마지막 동기화(또는 받기 시작)가
#                                          list 는 KS_PULL_EVERY 분(기본 1440, 하루), miss 는 KS_PULL_MISS 분(기본 60)보다 오래됐으면 동기화하고 KS_PULL_WAIT 초(기본 15)까지 기다린다.
#                                          "== 자동 받기 ==" 아래에 결과를 낸다. 종료 코드: 0 받지 않음(출력 없음) · 3 끝남 · 4 시간 안에 끝나지 않아 뒤에서 계속
#   (시험용 환경 변수 KS_SYNC_FILTER 는 sync.js 로 넘어감)
# 동기화할 때 이 PC 의 age 키가 없거나 예전 형식이면 새로 만든다(deps.zsh ks_ensure_age_key). 새 PC 면 공개 키를 올려 승인 대기로 끝난다
# 출력: 항목별 처리 요약(합니다체) 뒤에 끝 안내(sync.js 의 승인 대기 · 승인 요청, 마지막 줄은 질문)를 둔다.
#   값은 출력하지 않는다. 같은 내용을 설정 폴더의 last-sync.log 에 남기고 끝에
#   "== 결과: 종료 코드 N · <UTC 시각> ==" 줄을 붙인다(목록 알림이 읽음. 다른 동기화가 진행 중이라 멈춘 때는 남기지 않음)
set -u
dir=${0:A:h}
# KS_CONF_DIR: 시험용 설정 폴더(bw.js 와 같음)
conf_dir=${KS_CONF_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/agent-keyring}
# 예전 이름(keychain-secrets)의 설정 폴더만 있으면 새 이름으로 옮김 (설정 · 동기화 기준 파일 유지)
[[ ! -e $conf_dir && -d ${conf_dir:h}/keychain-secrets ]] && mv "${conf_dir:h}/keychain-secrets" "$conf_dir"
conf=$conf_dir/config.json
sync_log=$conf_dir/last-sync.log

json_get() {
  osascript -l JavaScript -e 'function run(a) { let v = JSON.parse(a[0] || "{}"); for (const k of a[1].split(".")) { v = (v || {})[k]; } return v === undefined || v === null ? "" : String(v); }' "$1" "$2"
}

# --notice: 마지막 동기화 결과 알림. 동기화는 시작하지 않는다. kc.ps1 의 Invoke-KsSyncNotice 와 같은 규칙
if [[ ${1:-} == --notice ]]; then
  [[ -r $conf ]] || exit 0
  cfg=$(<"$conf")
  # Bitwarden 저장소는 동기화 설정과 상관없이 받기 결과를 알린다
  if [[ $(json_get "$cfg" store) != bitwarden ]]; then
    method=$(json_get "$cfg" sync.method)
    [[ -n $method && $method != none ]] || exit 0
  fi
  if [[ -r $sync_log ]]; then
    lines=("${(@f)$(<$sync_log)}")
    if [[ ${lines[-1]:-} =~ '^== 결과: 종료 코드 ([0-9]+) · ([^ ]+) ==$' ]]; then
      code=${match[1]}
      when=${match[2]}
      body=("${(@)lines[1,-2]}")
      reason=''
      # 끝 안내의 제목 줄 다음에 오는 들여쓴 기기 줄을 알림으로 냄(번호 · 주의 줄 제외). 2.3.x 이하가 남긴 기록 형식도 읽음
      mode=''
      for l in "${body[@]}"; do
        case $l in
          '동기화 승인 대기 '*건) mode=wait ;;
          '동기화 승인 요청 '*건) mode=req ;;
          '  '*)
            d=${l#"${l%%[^[:space:]]*}"}
            [[ $d =~ '^[0-9]+\. (.*)$' ]] && d=${match[1]}
            [[ $d == 주의:* ]] && continue
            case $mode in
              wait) print -r -- "[agent-keyring 알림] 동기화 승인 대기 중입니다. 승인된 PC 에서 승인한 뒤 다시 동기화하면 항목을 받습니다 ($d)" ;;
              req) print -r -- "[agent-keyring 알림] 동기화 승인 요청이 있습니다. \"키링 동기화해줘\" 로 확인하십시오 ($d)" ;;
            esac
            ;;
          '승인 대기(이 PC): '*) print -r -- "[agent-keyring 알림] 동기화 승인 대기 중입니다. 승인된 PC 에서 승인한 뒤 다시 동기화하면 항목을 받습니다 (${l#*: })" ;;
          '승인 대기: '*) print -r -- "[agent-keyring 알림] 동기화 승인 요청이 있습니다. \"키링 동기화해줘\" 로 확인하십시오 (${l#*: })" ;;
          '실패: '*) mode=''; reason=${l#실패: } ;;
          *) mode='' ;;
        esac
      done
      if (( code != 0 )); then
        if [[ -z $reason ]]; then
          for l in "${(@Oa)body}"; do
            [[ -n ${l//[[:space:]]/} ]] && { reason=$l; break; }
          done
        fi
        print -r -- "[agent-keyring 알림] 동기화하지 못했습니다 ($when): $reason"
      fi
    fi
  fi
  exit 0
fi

# --pull: 자동 받기. kc.ps1 의 Invoke-KsAutoPull 과 같은 규칙
if [[ ${1:-} == --pull ]]; then
  mode=${2:-list}
  [[ -r $conf ]] || exit 0
  cfg=$(<"$conf")
  # Bitwarden 저장소는 동기화 설정과 상관없이 받는다(아래 동기화가 bw.js pull 을 실행)
  if [[ $(json_get "$cfg" store) != bitwarden ]]; then
    method=$(json_get "$cfg" sync.method)
    [[ -n $method && $method != none ]] || exit 0
    [[ $(json_get "$cfg" sync.autoPush) == false ]] && exit 0
  fi
  [[ -d $conf_dir/sync.lock ]] && exit 0
  zmodload zsh/datetime
  zmodload -F zsh/stat b:zstat
  every=$(( ${KS_PULL_EVERY:-1440} * 60 ))
  [[ $mode == miss ]] && every=$(( ${KS_PULL_MISS:-60} * 60 ))
  started=$conf_dir/last-sync.started
  for f in $sync_log $started; do
    if [[ -e $f ]]; then
      mt=$(zstat +mtime -- "$f" 2> /dev/null) || mt=0
      (( EPOCHSECONDS - mt < every )) && exit 0
    fi
  done
  : > "$started"
  out=$conf_dir/pull.out
  rm -f "$out" "$out.done"
  # 뒤에서 동기화(기록은 평소처럼 last-sync.log). 출력은 파일로만 보내 부른 쪽(목록)이 끝나기를 기다리지 않게 한다
  ( zsh "${0:A}" < /dev/null > "$out" 2>&1; print $? > "$out.done" ) < /dev/null > /dev/null 2>&1 &!
  wait_s=${KS_PULL_WAIT:-15}
  for (( i = 0; i < wait_s * 5; i++ )); do
    [[ -e $out.done ]] && break
    sleep 0.2
  done
  print '== 자동 받기 =='
  if [[ -e $out.done ]]; then
    cat "$out"
    rm -f "$out" "$out.done"
    exit 3
  fi
  if (( wait_s == 0 )); then
    # KS_PULL_WAIT=0: 찾는 항목이 이미 있어 기다리지 않음(kc.js list 의 거른 목록)
    print -r -- '뒤에서 받고 있습니다 (결과는 다음 목록 때 알립니다).'
  else
    print -r -- "${wait_s}초 안에 끝나지 않아 뒤에서 계속합니다 (결과는 다음 목록 때 알립니다)."
  fi
  exit 4
fi

# 결과를 last-sync.log 에 남김. 자기 자신을 한 번 더 실행해 출력을 화면과 기록에 함께 보낸다
if [[ -z ${KS_SYNC_LOGGED:-} ]]; then
  mkdir -p "$conf_dir"
  tmp=$sync_log.$$
  KS_SYNC_LOGGED=1 zsh "${0:A}" "$@" 2>&1 | tee "$tmp"
  code=${pipestatus[1]}
  # 다른 동기화가 진행 중이라 멈춘 것은 기록하지 않음(진행 중인 동기화의 결과가 기록됨)
  if (( code != 0 )) && grep -q '다른 동기화가 진행 중' "$tmp"; then
    rm -f "$tmp"
    exit $code
  fi
  print -r -- "== 결과: 종료 코드 $code · $(date -u +%Y-%m-%dT%H:%M:%SZ) ==" >> "$tmp"
  mv -f "$tmp" "$sync_log"
  exit $code
fi

# 승인 · 승인 취소 인자는 sync.js 로 --approve=<값> 형태로 넘김
js_args=()
while (( $# )); do
  case $1 in
    --approve|--remove)
      (( $# >= 2 )) || { print '사용법: sync.sh [--approve <키|이름>] [--remove <키|이름>]'; exit 2; }
      js_args+=("$1=$2")
      shift 2
      ;;
    --approve=*|--remove=*)
      js_args+=("$1")
      shift
      ;;
    *)
      print "모르는 인자입니다: $1"
      exit 2
      ;;
  esac
done
base=$conf_dir/sync-base.age

[[ -r $conf ]] || { print '설정 파일이 없습니다. 셋업을 먼저 실행하십시오.'; exit 1; }
cfg=$(<"$conf")

# 같은 PC 에서 동기화가 겹치지 않게 잠금 (자동 동기화 + 직접 동기화). 60초 기다려도 안 풀리면 멈춤
lock=$conf_dir/sync.lock
for i in {1..60}; do
  mkdir "$lock" 2> /dev/null && break
  (( i == 60 )) && { print "다른 동기화가 진행 중입니다 ($lock). 끝난 뒤 다시 실행하십시오."; exit 1; }
  sleep 1
done
trap 'rmdir "$lock" 2> /dev/null' EXIT
# Bitwarden 저장소: 키링 동기화(age · git · 폴더) 대신 Bitwarden 금고를 받는다
if [[ $(json_get "$cfg" store) == bitwarden ]]; then
  osascript -l JavaScript "$dir/bw.js" pull 2>&1
  exit $?
fi
method=$(json_get "$cfg" sync.method)

# 동기화를 켰으면 age 가 필요. 없으면 Homebrew 로 자동 설치
if [[ -n $method && $method != none ]]; then
  source "$dir/deps.zsh"
  ks_ensure_age || { print '실패: 동기화에 age 가 필요합니다 (자동 설치 실패). brew install age 로 설치한 뒤 다시 동기화하십시오.'; exit 1; }
  # 이 PC 의 키가 없거나 예전 형식이면 새로 만듦(셋업을 다시 열지 않아도 됨). 새 PC 면 이 동기화에서 공개 키가 올라가 승인 대기가 됨
  ks_ensure_age_key "$conf_dir" || { print "실패: $(ks_device_name) 의 동기화 키를 준비하지 못했습니다. $REPLY"; exit 1; }
  [[ $ks_age_created == true ]] && print -r -- "$REPLY"
fi

# 병합 엔진 실행. 새 base 는 $base.new 에 쓰고, 올리기 성공 뒤 제자리로 옮김.
#   끝 안내(승인 대기 · 승인 요청)는 $tail_file 에 받아 두었다가 올리기에 성공한 뒤 맨 끝에 출력한다(마지막 줄이 질문이 되게)
tail_file=$conf_dir/sync-tail.txt
merge() {
  local out code
  rm -f "$base.new" "$tail_file"
  [[ -f $base ]] && cp -p "$base" "$base.new"
  out=$(KS_SYNC_TAIL=$tail_file osascript -l JavaScript "$dir/sync.js" "$1" "$base.new" "${js_args[@]}")
  code=$?
  [[ -n ${out//[[:space:]]/} ]] && print -r -- "$out"
  return $code
}

commit_base() {
  [[ -f $base.new ]] && mv -f "$base.new" "$base"
}

case $method in
  ''|none)
    print '동기화가 꺼져 있습니다. 셋업에서 방식을 고르십시오.'
    exit 0
    ;;
  folder|gdrive|icloud)
    folder=$(json_get "$cfg" sync.folder)
    [[ -n $folder ]] || { print '동기화 폴더가 비어 있습니다. 셋업에서 고르십시오.'; exit 1; }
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
    [[ -n $url ]] || { print 'git 저장소 주소가 비어 있습니다. 셋업에서 고르십시오.'; exit 1; }
    # 공개 저장소면 올리지 않음. 암호문이어도 누구나 받아 가 두고두고 풀어 볼 수 있고, 지워도 기록 · 포크에 남는다
    if ks_github_public "$url"; then
      print "실패: 동기화 저장소 $REPLY 가 공개 저장소입니다. 비공개로 바꾼 뒤 동기화하십시오 (GitHub 저장소 Settings → General → Danger Zone → Change visibility)."
      exit 1
    fi
    repo=$conf_dir/sync-repo
    git_c=(git -C "$repo")
    case $auth in
      token|keyring|gh)
        if [[ $auth == token ]]; then
          cred=KS_GIT_TOKEN
          osascript -l JavaScript "$dir/kc.js" svc "$cred" > /dev/null 2>&1 || { print 'git 토큰이 없습니다. 셋업에서 토큰을 입력하십시오.'; exit 1; }
        elif [[ $auth == gh ]]; then
          # 셋업 창에서 로그인한 계정의 토큰(keyring/KS_GH_TOKEN)만 쓴다. 이 PC 의 gh 로그인은 쓰지 않음.
          # 동기화(자동 동기화 포함)에서는 로그인 창을 띄우지 않음. 로그인은 셋업 창 · gh-login.sh 에서
          ks_git_https_host "$url" || { print "GitHub 로그인(gh) 방식은 https 주소만 씁니다 (예: https://github.com/<계정>/<저장소>.git): $url"; exit 1; }
          cred=KS_GH_TOKEN
          [[ $(osascript -l JavaScript "$dir/kc.js" get "$cred" site 2> /dev/null) == "https://$REPLY" ]] || { print "GitHub 로그인 필요 ($REPLY). 셋업 창에서 로그인하십시오."; exit 1; }
        fi
        [[ -n $cred ]] || { print 'git 인증 항목이 비어 있습니다. 셋업에서 고르십시오.'; exit 1; }
        # 인증 항목 이름 · 도우미 경로는 git 이 셸로 실행하는 명령 문자열에 들어가므로 규칙에 맞는지 먼저 확인
        [[ $cred =~ '^[A-Z0-9_]+$' ]] || { print "인증 항목 이름이 규칙에 맞지 않습니다: $cred"; exit 1; }
        osascript -l JavaScript "$dir/kc.js" svc "$cred" > /dev/null 2>&1 || { print "인증 항목이 없습니다: keyring/$cred"; exit 1; }
        [[ $dir != *\'* ]] || { print "스킬 경로에 ' 가 있어 git 인증 도우미를 등록하지 못했습니다: $dir"; exit 1; }
        # 토큰은 git 이 요청할 때 git-cred.sh 가 키체인에서 읽어 줌. 사용자 이름 · 토큰은 명령 문자열에 넣지 않음. 다른 자격 증명 도우미는 쓰지 않음
        git_c+=(-c credential.helper= -c "credential.helper=!'$dir/git-cred.sh' $cred")
        ;;
      system) ;;
      *)
        print "알 수 없는 git 인증 방식입니다: $auth"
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
    #   줄바꿈 변환 끔(암호문 손상 방지) · 실행 권한 비트 무시 · 한글 파일 이름 그대로 · 커밋 서명 끔(자동 동기화 중 서명 창 · 실패 방지)
    for kv in core.autocrlf=false core.eol=lf core.safecrlf=false core.filemode=false core.quotepath=false \
      core.precomposeunicode=true commit.gpgsign=false; do
      git -C "$repo" config "${kv%%=*}" "${kv#*=}"
    done
    for attempt in 1 2; do
      if GIT_TERMINAL_PROMPT=0 $git_c ls-remote --exit-code --heads origin "$branch" > /dev/null 2>&1; then
        GIT_TERMINAL_PROMPT=0 $git_c fetch -q origin "$branch" || { print 'git 저장소에서 받지 못했습니다. 권한 · 네트워크를 확인한 뒤 다시 동기화하십시오.'; exit 1; }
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
        print 'git 저장소에 올리지 못했습니다. 권한 · 네트워크를 확인한 뒤 다시 동기화하십시오.'
        exit 1
      fi
    done
    ;;
  *)
    print "알 수 없는 동기화 방식입니다: $method"
    exit 1
    ;;
esac
# 승인 대기면 끝 안내만, 아니면 완료 줄 뒤에 끝 안내(승인 요청 · 승인한 PC 안내)를 붙임. 마지막 줄은 질문
if [[ -s $tail_file && $(head -n 1 "$tail_file") == '동기화 승인 대기 '* ]]; then
  cat "$tail_file"
else
  print '동기화를 마쳤습니다.'
  [[ -s $tail_file ]] && { print; cat "$tail_file"; }
fi
rm -f "$tail_file"
