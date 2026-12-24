#!/bin/zsh
# agent-keyring 동기화 (macOS). 키체인 keyring/ 항목을 Bitwarden 금고 · 동기화 폴더(.keyring 파일)와 맞춘다(bw.js sync, 3방향 병합).
# 동기화 폴더가 연결돼 있으면 폴더 받기 -> Bitwarden(연결돼 있으면) -> 폴더 쓰기 순서다. 2.x 의 age · git 동기화와 PC 승인은 3.0.0 부터 없다
# 사용: sync.sh                    동기화. 결과를 화면과 설정 폴더의 last-sync.log 에 남기고 끝에 "== 결과: 종료 코드 N · <UTC 시각> ==" 줄을 붙인다
#       sync.sh --notice           목록(kc.js list)이 부른다. 마지막 동기화가 실패했으면 [agent-keyring 알림] 줄을 낸다. 동기화는 시작하지 않는다
#       sync.sh --after-unlock     잠금 해제 직후 keyring 이 분리 실행한다. 남은 평문 항목을 봉인하고(bw.js lock-reseal), Bitwarden 이나 동기화 폴더가 연결돼 있으면
#                                  주기와 관계없이 받기(동기화)를 한 번 한다. 출력은 설정 폴더의 pull.out 에만 남기고, Touch ID 창은 띄우지 않는다(KS_NO_PROMPT=1)
#       sync.sh --pull list|miss   자동 동기화. 목록(list) · 찾는 항목이 없을 때(miss) 부른다. Bitwarden 이나 동기화 폴더가 연결돼 있고 자동 동기화를 끄지 않았을 때,
#                                  동기화 폴더에 다른 기기 파일이 새로 들어왔으면(bw.js folder-status --fresh) 바로, Bitwarden 이 연결돼 있으면 마지막 동기화(또는 시작)가
#                                  list 는 KS_PULL_EVERY 분(기본 1440, 하루), miss 는 KS_PULL_MISS 분(기본 60)보다 오래됐으면 받고 KS_PULL_WAIT 초(기본 15)까지 기다린다.
#                                  폴더만 연결된 PC 는 주기 받기를 하지 않는다(받을 것이 폴더 파일뿐이고, 폴더가 없을 때 받기를 시작하지 않기 위함).
#                                  "== 자동 받기 ==" 아래에 결과를 낸다. 종료 코드: 0 받지 않음(출력 없음) · 3 끝남 · 4 시간 안에 끝나지 않아 뒤에서 계속
#                                  잠금(Touch ID)을 쓰고 잠겨 있으면 받지 않고 표준 오류에 "잠겨 있어 동기화를 건너뜀" 한 줄을 낸 뒤 종료 코드 0.
#                                  자동 받기는 Touch ID 창을 띄우지 않는다(시작한 동기화에 KS_NO_PROMPT=1, 도중에 잠기면 그 동기화가 종료 코드 6)
# 종료 코드(동기화): 0 성공, 1 실패(일부 항목 포함), 2 오프라인, 4 Bitwarden 잠금 해제 필요, 6 키링 잠금(Touch ID) 해제를 받지 못함
set -u
dir=${0:A:h}
# KS_CONF_DIR: 시험용 설정 폴더(bw.js 와 같음)
conf_dir=${KS_CONF_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/agent-keyring}
sync_log=$conf_dir/last-sync.log

# 같은 PC 동기화 잠금(sync.lock 폴더, owner 파일에 잡은 프로세스 번호). bw.js withSyncLock 과 같은 규칙
lock=$conf_dir/sync.lock
# owner 파일 내용(공백 제거)을 $1 폴더에서 읽어 REPLY 에 둔다. 없으면 빈 값
lock_owner() {
  REPLY=''
  { [[ -r $1/owner ]] && REPLY=$(< "$1/owner"); } 2> /dev/null
  REPLY=${REPLY//[[:space:]]/}
}
# 오래된 잠금인지($1 폴더, $2 owner): owner 가 유효한 pid 면 그 프로세스가 없을 때(권한이 없어 보내지 못하는 not permitted 는 살아 있음),
# owner 가 없거나 pid 가 아니면 폴더가 10초보다 오래됐을 때
lock_stale() {
  local err mt
  if [[ $2 == <-> ]] && (( $2 > 0 )); then
    err=$(kill -0 $2 2>&1) && return 1
    [[ $err == *ermitted* ]] && return 1
    return 0
  fi
  zmodload zsh/datetime
  zmodload -F zsh/stat b:zstat
  mt=$(zstat +mtime -- "$1" 2> /dev/null) || return 1
  (( EPOCHSECONDS - mt > 10 ))
}
# 오래된 잠금을 회수한다. 판단한 뒤 폴더 이름을 바꿔(원자적, 한 프로세스만 성공) 옮기고, 옮긴 폴더가 판단한 것과 같은지 다시 확인한 뒤 지운다.
# 그 사이 다른 프로세스가 새로 잡았으면(다른 owner) sync.lock 이 없을 때만 이름을 되돌리고, 아니면 그대로 둔다. 지웠으면 0
lock_reclaim() {
  [[ -d $lock ]] || return 1
  local owner moved=$lock.stale.$$.$RANDOM
  lock_owner "$lock"; owner=$REPLY
  lock_stale "$lock" "$owner" || return 1
  mv "$lock" "$moved" 2> /dev/null || return 1
  lock_owner "$moved"
  if [[ $REPLY != $owner ]] || ! lock_stale "$moved" "$owner"; then
    [[ -e $lock ]] || mv "$moved" "$lock" 2> /dev/null
    return 1
  fi
  rm -rf "$moved"
}

# --notice: 마지막 동기화가 실패했으면 알림
if [[ ${1:-} == --notice ]]; then
  [[ -r $sync_log ]] || exit 0
  lines=("${(@f)$(<$sync_log)}")
  if [[ ${lines[-1]:-} =~ '^== 결과: 종료 코드 ([0-9]+) · ([^ ]+) ==$' ]] && (( match[1] != 0 )); then
    when=${match[2]}
    # 까닭은 마지막 "실패:" 줄(폴더 목록 줄이 뒤에 붙으므로), 없으면 마지막 줄
    reason=''
    for l in "${(@Oa)lines[1,-2]}"; do
      [[ $l == '실패: '* ]] && { reason=$l; break; }
    done
    if [[ -z $reason ]]; then
      for l in "${(@Oa)lines[1,-2]}"; do
        [[ -n ${l//[[:space:]]/} ]] && { reason=$l; break; }
      done
    fi
    what='Bitwarden 과'
    grep -qE '"server"[[:space:]]*:' "$conf_dir/config.json" 2> /dev/null || what='폴더와'
    print -r -- "[agent-keyring 알림] $what 동기화하지 못했습니다 ($when): ${reason#실패: }"
  fi
  exit 0
fi

# --after-unlock: 잠금 해제 뒤 재봉인과 받기 한 번. 출력은 pull.out 에만 남긴다(부른 쪽은 기다리지 않음)
if [[ ${1:-} == --after-unlock ]]; then
  mkdir -p "$conf_dir"
  out=$conf_dir/pull.out
  # KS_BG=1: 사용자가 직접 한 작업이 아니므로 키링 잠금의 마지막 사용 시각을 바꾸지 않는다(유휴 잠금을 미루지 않음)
  export KS_NO_PROMPT=1 KS_BG=1
  {
    osascript -l JavaScript "$dir/bw.js" lock-reseal
    rc=$?
    # 잠겨 있으면(6) 받지 않는다. 연결 · 자동 동기화 설정은 --pull 과 같이 본다(주기 확인만 하지 않음)
    if (( rc != 6 )) && ! grep -qE '"autoSync"[[:space:]]*:[[:space:]]*false' "$conf_dir/config.json" 2> /dev/null \
       && grep -qE '"(server|path)"[[:space:]]*:' "$conf_dir/config.json" 2> /dev/null; then
      print '== 잠금 해제 뒤 받기 =='
      zsh "${0:A}"
    fi
  } < /dev/null > "$out" 2>&1
  exit 0
fi

# --pull: 자동 동기화. 뒤에서 동기화하고 정해진 시간까지만 기다린다. Bitwarden · 동기화 폴더가 모두 연결되지 않았으면 하지 않는다
if [[ ${1:-} == --pull ]]; then
  mode=${2:-list}
  bw_on=0 folder_on=0
  grep -qE '"server"[[:space:]]*:' "$conf_dir/config.json" 2> /dev/null && bw_on=1
  # 설정에서 "path" 는 동기화 폴더(folder.path)에만 있다. 정확한 판정은 bw.js folder-status --fresh 가 한다
  grep -qE '"path"[[:space:]]*:' "$conf_dir/config.json" 2> /dev/null && folder_on=1
  (( bw_on || folder_on )) || exit 0
  # 자동 동기화를 껐으면("autoSync": false) 자동 받기도 하지 않는다
  grep -qE '"autoSync"[[:space:]]*:[[:space:]]*false' "$conf_dir/config.json" 2> /dev/null && exit 0
  # 잠겨 있으면 받지 않는다(받으려면 값을 열어야 함). 잠금을 쓰지 않으면 KS_LOCK 확인(속성만)만 하고 지나간다
  source "$dir/pw.zsh"
  if [[ $(ks_lock_state) == locked ]]; then
    print -u2 '잠겨 있어 동기화를 건너뜀'
    exit 0
  fi
  [[ -d $lock ]] && ! lock_reclaim && exit 0
  # 동기화 폴더에 다른 기기 파일이 새로 들어왔으면 주기와 관계없이 받는다(로컬 파일 확인만, 폴더가 없으면 받지 않음)
  fresh=0
  (( folder_on )) && osascript -l JavaScript "$dir/bw.js" folder-status --fresh > /dev/null 2>&1 && fresh=1
  mkdir -p "$conf_dir"
  started=$conf_dir/last-sync.started
  if (( ! fresh )); then
    (( bw_on )) || exit 0
    zmodload zsh/datetime
    zmodload -F zsh/stat b:zstat
    every=$(( ${KS_PULL_EVERY:-1440} * 60 ))
    [[ $mode == miss ]] && every=$(( ${KS_PULL_MISS:-60} * 60 ))
    for f in $sync_log $started; do
      if [[ -e $f ]]; then
        mt=$(zstat +mtime -- "$f" 2> /dev/null) || mt=0
        (( EPOCHSECONDS - mt < every )) && exit 0
      fi
    done
  fi
  : > "$started"
  out=$conf_dir/pull.out
  rm -f "$out" "$out.done"
  # 출력은 파일로만 보내 부른 쪽(목록)이 끝나기를 기다리지 않게 한다
  ( KS_NO_PROMPT=1 KS_BG=1 zsh "${0:A}" < /dev/null > "$out" 2>&1; print $? > "$out.done" ) < /dev/null > /dev/null 2>&1 &!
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
    print -r -- '뒤에서 받고 있습니다 (결과는 다음 목록 때 알립니다).'
  else
    print -r -- "${wait_s}초 안에 끝나지 않아 뒤에서 계속합니다 (결과는 다음 목록 때 알립니다)."
  fi
  exit 4
fi

(( $# == 0 )) || { print "모르는 인자입니다: $1 (3.0.0 부터 PC 승인 · 동기화 방식 설정은 없습니다)"; exit 2; }

# 같은 PC 에서 동기화가 겹치지 않게 잠금. 60초 기다려도 안 풀리면 멈춤
mkdir -p "$conf_dir"
for i in {1..60}; do
  { mkdir "$lock" 2> /dev/null || { lock_reclaim && mkdir "$lock" 2> /dev/null; } } && break
  (( i == 60 )) && { print "다른 동기화가 진행 중입니다 ($lock). 끝난 뒤 다시 실행하십시오."; exit 1; }
  sleep 1
done
print -r -- $$ > "$lock/owner"
# 놓기: 내 owner 면 owner 와 폴더를 지운다. owner 가 없으면 폴더만(빈 폴더만 지워짐). 남의 owner 면 그대로 둔다
trap 'lock_owner "$lock"; [[ $REPLY == $$ ]] && rm -f "$lock/owner"; [[ -z $REPLY || $REPLY == $$ ]] && rmdir "$lock" 2> /dev/null' EXIT
tmp=$sync_log.$$
osascript -l JavaScript "$dir/bw.js" sync 2>&1 | tee "$tmp"
code=${pipestatus[1]}
print -r -- "== 결과: 종료 코드 $code · $(date -u +%Y-%m-%dT%H:%M:%SZ) ==" >> "$tmp"
mv -f "$tmp" "$sync_log"
exit $code
