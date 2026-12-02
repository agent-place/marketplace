#!/bin/zsh
# 2.1.x 이하가 ~/.zshrc 에 남긴 셸 연동 코드를 찾거나 지운다 (2.2.0 부터 셸 시작 때 환경 변수로 올리지 않음).
#   지우는 것: 예전 버전이 넣은 코드와 글자까지 같은 부분만 바꿔 치워 지운다. 범위(시작 ~ 끝 표시)로 지우지 않는다
#     - 표시 줄: # >>> agent-keyring >>> · # <<< agent-keyring <<< (예전 이름 keychain-secrets 도)
#     - 로드 코드: 셋업 · README 가 넣던 한 줄 로더 () { local f=( ... load-env.zsh ... ); ... } (예전 이름 keychain-secrets 도)
#   로드 코드가 다른 코드와 한 줄에 있으면 로드 코드 부분만 지우고 나머지는 남긴다
#   글자가 다른(고쳐 넣은) load-env.zsh 줄은 건드리지 않고 위치만 알린다 (shell=manual)
#   백업은 사용자가 정한다: 지울 때 --backup(~/.zshrc.bak-agent-keyring 에 백업) 또는 --no-backup 중 하나를 꼭 준다
# 사용: clean-shell.sh --check                 찾기만 함
#       clean-shell.sh --backup | --no-backup   찾은 코드를 지움
# 출력 첫 줄: shell=clean (없음) | shell=found (있음, --check) | shell=cleaned (지움) | shell=manual (직접 지워야 할 줄만 남음)
#   종료 코드: 0, 백업 여부를 주지 않으면 2
set -u
setopt extendedglob
zshrc=${ZDOTDIR:-$HOME}/.zshrc
mode=${1:-}
case $mode in
  --check|--backup|--no-backup) ;;
  *)
    print '백업 여부를 정해 다시 실행: --backup (~/.zshrc.bak-agent-keyring 에 백업) 또는 --no-backup. 찾기만 하려면 --check'
    exit 2
    ;;
esac

markers=()
loaders=()
for n in agent-keyring keychain-secrets; do
  markers+=("# >>> $n >>>" "# <<< $n <<<")
  loaders+=("() { local f=( ~/.claude/plugins/cache/*/$n/*/skills/$n/scripts/load-env.zsh(NnOn) ~/.claude/skills/$n/scripts/load-env.zsh(N) ); (( \$#f )) && source \$f[1] }")
done
leftover='(agent-keyring|keychain-secrets)/.*load-env\.zsh'

[[ -f $zshrc ]] || { print 'shell=clean'; exit 0; }
lines=("${(@f)$(cat -- "$zshrc")}")
out=()
changed=()   # "줄번호: 원래 줄" (지웠거나 일부를 지운 줄)
manual=()    # "줄번호: 줄" (글자가 달라 건드리지 않은 load-env 줄)
for (( i = 1; i <= ${#lines}; i++ )); do
  l=${lines[i]}
  trimmed=${${l##[[:space:]]#}%%[[:space:]]#}
  if (( ${markers[(Ie)$trimmed]} )); then
    changed+=("$i: $l")
    continue
  fi
  new=$l
  for code in "${loaders[@]}"; do
    new=${new//"$code"/}
  done
  if [[ $new != "$l" ]]; then
    changed+=("$i: $l")
    # 로드 코드만 있던 줄(공백 · ; 만 남음)은 줄째 지움
    [[ $new == [[:space:]\;]# ]] && continue
    l=$new
  elif [[ $l =~ $leftover ]]; then
    manual+=("$i: $l")
  fi
  out+=("$l")
done

if (( ! ${#changed} )); then
  if (( ${#manual} )); then
    print 'shell=manual'
    print "직접 지워야 함: $zshrc 의 아래 줄은 예전 버전이 넣은 코드와 글자가 달라 건드리지 않음"
    print -rl -- "${manual[@]}"
  else
    print 'shell=clean'
  fi
  exit 0
fi
if [[ $mode == --check ]]; then
  print 'shell=found'
  print "예전 셸 연동 코드가 $zshrc 에 남아 있음 (2.2.0 부터 쓰지 않음). 지울 줄:"
  print -rl -- "${changed[@]}"
  (( ${#manual} )) && { print '글자가 달라 자동으로 지우지 않을 줄:'; print -rl -- "${manual[@]}"; }
  print "지우려면 사용자에게 지울지 · 백업할지 물은 뒤: $0 --backup (~/.zshrc.bak-agent-keyring 에 백업) 또는 --no-backup"
  exit 0
fi

if [[ $mode == --backup ]]; then
  cp -p "$zshrc" "$zshrc.bak-agent-keyring" || { print '실패: 백업하지 못해 지우지 않음'; exit 1; }
fi
# 지운 자리 끝에 남은 빈 줄 정리
while (( ${#out} )) && [[ -z ${out[-1]} ]]; do
  out[-1]=()
done
print -rl -- "${out[@]}" > "$zshrc"
print 'shell=cleaned'
print "지운 줄 (${#changed}줄, 줄 번호는 원래 파일 기준):"
print -rl -- "${changed[@]}"
[[ $mode == --backup ]] && print "백업: $zshrc.bak-agent-keyring" || print '백업 없음 (--no-backup)'
(( ${#manual} )) && { print '직접 지워야 함 (글자가 달라 건드리지 않음):'; print -rl -- "${manual[@]}"; }
print '새 터미널부터 반영된다. 이미 열린 터미널의 환경 변수는 그 터미널을 닫아야 사라진다'
