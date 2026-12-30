#!/bin/zsh
# agent-keyring 키링 잠금(macOS, Touch ID) 조작. 켜기 · 끄기는 셋업 창의 잠금 탭에서만 한다. 시간 설정은 잠금 탭 또는 폰 승인(settings --phone)
# 사용: lock.sh status            잠금 상태 줄(비밀 값 없음)
#       lock.sh lock              지금 잠근다. 잠금을 쓰지 않으면 임시 잠금(사용 차단, hold.json)을 건다. 값은 암호화하지 않는다(종료 코드 0)
#       lock.sh unlock            Touch ID 로 잠금 해제(임시 잠금도 같은 방법으로 푼다). 받지 못하면 종료 코드 6
#       lock.sh unlock --phone    폰 승인 링크를 출력하고 바로 끝난다. 결과는 lock.sh phone wait
#       lock.sh phone add [--page URL]  폰 승인 등록(Mac 앞에서). Touch ID 뒤 등록 창(QR · 링크)을 띄우고 결과까지 기다린다.
#                                 등록 0, [나중에] · 거부 · 시간 초과 6, 화면 없는 세션(SSH 등) 1. 이미 등록돼 있으면 다시 등록할지 묻는다
#       lock.sh settings --phone [--idle 시간] [--max 시간]  시간 설정 변경 폰 승인 링크를 출력하고 바로 끝난다. 결과는 lock.sh phone wait.
#                                 시간: 1d2h30m · 6h · 45m · 0(사용 안 함). 주지 않은 칸은 지금 값 유지
#       lock.sh phone remove      폰 승인 등록 삭제(인증 없음)
#       lock.sh phone wait [초]   마지막 폰 요청의 결과를 기다린다. 성공 0, 거부 · 시간 초과 6
# 종료 코드: 0 성공, 2 사용법 오류, 6 잠금 해제를 받지 못함(keyring 종료 코드를 그대로 전달)
set -u
dir=${0:A:h}
K=$dir/mac/AgentKeyring.app/Contents/MacOS/keyring
usage() { print -u2 '사용: lock.sh status | lock | unlock [--phone] | settings --phone [--idle 시간] [--max 시간] | phone add [--page URL] | phone remove | phone wait [초]'; exit 2; }
case ${1:-} in
  status) (( $# == 1 )) || usage
          exec osascript -l JavaScript "$dir/bw.js" lock-status ;;
  lock)   (( $# == 1 )) || usage
          exec "$K" lock ;;
  unlock) if (( $# == 1 )); then exec "$K" unlock; fi
          [[ $# == 2 && $2 == --phone ]] || usage
          exec "$K" phone-unlock ;;
  settings) [[ ${2:-} == --phone ]] || usage
          exec "$K" phone-settings "${@:3}" ;;
  phone)  case ${2:-} in
            add)    [[ $# == 2 || ( $# == 4 && ${3:-} == --page ) ]] || usage
                    exec osascript -l JavaScript "$dir/bw.js" phone-add "${@:3}" ;;
            remove) (( $# == 2 )) || usage
                    exec "$K" phone-remove ;;
            wait)   [[ $# == 2 || ( $# == 3 && ${3:-} == <-> ) ]] || usage
                    exec "$K" phone-wait "${@:3}" ;;
            *)      usage ;;
          esac ;;
  *)      usage ;;
esac
