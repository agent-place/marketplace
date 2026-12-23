#!/bin/zsh
# agent-keyring 키링 잠금(macOS, Touch ID) 조작. 켜기 · 끄기 · 설정 변경은 셋업 창의 잠금 탭에서만 한다
# 사용: lock.sh status    잠금 상태 줄(비밀 값 없음)
#       lock.sh lock      지금 잠근다
#       lock.sh unlock    Touch ID 로 잠금 해제. 받지 못하면 종료 코드 6
# 종료 코드: 0 성공, 2 사용법 오류, 6 잠금 해제를 받지 못함(ksagent 종료 코드를 그대로 전달)
set -u
dir=${0:A:h}
case ${1:-} in
  status) (( $# == 1 )) || { print -u2 '사용: lock.sh status | lock | unlock'; exit 2; }
          exec osascript -l JavaScript "$dir/bw.js" lock-status ;;
  lock)   (( $# == 1 )) || { print -u2 '사용: lock.sh status | lock | unlock'; exit 2; }
          exec "$dir/mac/AgentKeyring.app/Contents/MacOS/ksagent" lock ;;
  unlock) (( $# == 1 )) || { print -u2 '사용: lock.sh status | lock | unlock'; exit 2; }
          exec "$dir/mac/AgentKeyring.app/Contents/MacOS/ksagent" unlock ;;
  *)      print -u2 '사용: lock.sh status | lock | unlock'; exit 2 ;;
esac
