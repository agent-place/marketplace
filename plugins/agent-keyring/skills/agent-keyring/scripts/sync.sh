#!/bin/zsh
# agent-keyring 동기화 (macOS). 키체인 keyring/ 항목과 Bitwarden 금고를 양방향으로 맞춘다(bw.js sync, 3방향 병합).
# 3.0.0 부터 age · git · 폴더 동기화와 PC 승인은 없다. 기기 간 전달은 Bitwarden 이 한다
# 사용: sync.sh                    동기화. 결과를 화면과 설정 폴더의 last-sync.log 에 남기고 끝에 "== 결과: 종료 코드 N · <UTC 시각> ==" 줄을 붙인다
#       sync.sh --notice           목록(kc.js list)이 부른다. 마지막 동기화가 실패했으면 [agent-keyring 알림] 줄을 낸다. 동기화는 시작하지 않는다
#       sync.sh --pull list|miss   자동 동기화. 목록(list) · 찾는 항목이 없을 때(miss) 부른다. Bitwarden 이 연결돼 있고 자동 동기화를 끄지 않았고 마지막 동기화(또는 시작)가
#                                  list 는 KS_PULL_EVERY 분(기본 1440, 하루), miss 는 KS_PULL_MISS 분(기본 60)보다 오래됐으면 받고 KS_PULL_WAIT 초(기본 15)까지 기다린다.
#                                  "== 자동 받기 ==" 아래에 결과를 낸다. 종료 코드: 0 받지 않음(출력 없음) · 3 끝남 · 4 시간 안에 끝나지 않아 뒤에서 계속
# 종료 코드(동기화): 0 성공, 1 실패(일부 항목 포함), 2 오프라인, 4 잠금 해제 필요
set -u
dir=${0:A:h}
# KS_CONF_DIR: 시험용 설정 폴더(bw.js 와 같음)
conf_dir=${KS_CONF_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/agent-keyring}
sync_log=$conf_dir/last-sync.log

# --notice: 마지막 동기화가 실패했으면 알림
if [[ ${1:-} == --notice ]]; then
  [[ -r $sync_log ]] || exit 0
  lines=("${(@f)$(<$sync_log)}")
  if [[ ${lines[-1]:-} =~ '^== 결과: 종료 코드 ([0-9]+) · ([^ ]+) ==$' ]] && (( match[1] != 0 )); then
    when=${match[2]}
    reason=''
    for l in "${(@Oa)lines[1,-2]}"; do
      [[ -n ${l//[[:space:]]/} ]] && { reason=$l; break; }
    done
    print -r -- "[agent-keyring 알림] Bitwarden 과 동기화하지 못했습니다 ($when): $reason"
  fi
  exit 0
fi

# --pull: 자동 동기화. 뒤에서 동기화하고 정해진 시간까지만 기다린다. Bitwarden 이 연결되지 않았으면 하지 않는다
if [[ ${1:-} == --pull ]]; then
  mode=${2:-list}
  grep -qE '"server"[[:space:]]*:' "$conf_dir/config.json" 2> /dev/null || exit 0
  # 자동 동기화를 껐으면("autoSync": false) 자동 받기도 하지 않는다
  grep -qE '"autoSync"[[:space:]]*:[[:space:]]*false' "$conf_dir/config.json" 2> /dev/null && exit 0
  [[ -d $conf_dir/sync.lock ]] && exit 0
  zmodload zsh/datetime
  zmodload -F zsh/stat b:zstat
  every=$(( ${KS_PULL_EVERY:-1440} * 60 ))
  [[ $mode == miss ]] && every=$(( ${KS_PULL_MISS:-60} * 60 ))
  mkdir -p "$conf_dir"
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
  # 출력은 파일로만 보내 부른 쪽(목록)이 끝나기를 기다리지 않게 한다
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
    print -r -- '뒤에서 받고 있습니다 (결과는 다음 목록 때 알립니다).'
  else
    print -r -- "${wait_s}초 안에 끝나지 않아 뒤에서 계속합니다 (결과는 다음 목록 때 알립니다)."
  fi
  exit 4
fi

(( $# == 0 )) || { print "모르는 인자입니다: $1 (3.0.0 부터 PC 승인 · 동기화 방식 설정은 없습니다)"; exit 2; }

# 같은 PC 에서 동기화가 겹치지 않게 잠금. 60초 기다려도 안 풀리면 멈춤
mkdir -p "$conf_dir"
lock=$conf_dir/sync.lock
for i in {1..60}; do
  mkdir "$lock" 2> /dev/null && break
  (( i == 60 )) && { print "다른 동기화가 진행 중입니다 ($lock). 끝난 뒤 다시 실행하십시오."; exit 1; }
  sleep 1
done
trap 'rmdir "$lock" 2> /dev/null' EXIT
tmp=$sync_log.$$
osascript -l JavaScript "$dir/bw.js" sync 2>&1 | tee "$tmp"
code=${pipestatus[1]}
print -r -- "== 결과: 종료 코드 $code · $(date -u +%Y-%m-%dT%H:%M:%SZ) ==" >> "$tmp"
mv -f "$tmp" "$sync_log"
exit $code
