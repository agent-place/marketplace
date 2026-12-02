#!/bin/zsh
# 2.1.x 이하가 ~/.zshrc 에 남긴 셸 연동 로드 줄을 찾거나 지운다 (2.2.0 부터 셸 시작 때 환경 변수로 올리지 않음).
#   지우는 것: 표시 블록(# >>> agent-keyring >>> ~ # <<< agent-keyring <<<, 예전 이름 keychain-secrets 블록)과
#              표시 블록 밖에 직접 넣은 load-env.zsh 로드 줄(README 의 한 줄 로더)
#   지우기 전에 ~/.zshrc.bak-agent-keyring 에 백업한다. 다른 줄은 건드리지 않는다
# 사용: clean-shell.sh --check   찾기만 함
#       clean-shell.sh           찾은 줄을 지움
# 출력 첫 줄: shell=clean (없음) | shell=found (있음, --check) | shell=cleaned (지움)
set -u
zshrc=${ZDOTDIR:-$HOME}/.zshrc
check=false
[[ ${1:-} == --check ]] && check=true
block_begin='^# >>> (agent-keyring|keychain-secrets) >>>$'
block_end='^# <<< (agent-keyring|keychain-secrets) <<<$'
loader='(agent-keyring|keychain-secrets)/.*load-env\.zsh'

if [[ ! -f $zshrc ]] || ! grep -qE "$block_begin|$loader" "$zshrc"; then
  print 'shell=clean'
  exit 0
fi
if $check; then
  print 'shell=found'
  print "예전 셸 로드 줄이 $zshrc 에 남아 있음 (2.2.0 부터 쓰지 않음). 지우려면 clean-shell.sh 실행:"
  grep -nE "$block_begin|$block_end|$loader" "$zshrc"
  exit 0
fi

cp -p "$zshrc" "$zshrc.bak-agent-keyring" || { print '실패: 백업하지 못해 지우지 않음'; exit 1; }
lines=("${(@f)$(cat -- "$zshrc")}")
out=()
removed=()
inside=false
for l in "${lines[@]}"; do
  if [[ $l =~ $block_begin ]]; then
    inside=true
  fi
  if $inside || [[ $l =~ $loader ]]; then
    removed+=("$l")
    [[ $l =~ $block_end ]] && inside=false
    continue
  fi
  out+=("$l")
done
# 지운 자리 끝에 남은 빈 줄 정리
while (( ${#out} )) && [[ -z ${out[-1]} ]]; do
  out[-1]=()
done
print -rl -- "${out[@]}" > "$zshrc"
print 'shell=cleaned'
print "지운 줄 (${#removed}줄):"
print -rl -- "${removed[@]}"
print "백업: $zshrc.bak-agent-keyring. 새 터미널부터 반영된다. 이미 열린 터미널의 환경 변수는 그 터미널을 닫아야 사라진다"
