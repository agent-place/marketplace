# age 준비 (macOS). settings.sh · sync.sh 가 source 한다.
# ks_ensure_age: age · age-keygen 이 있으면 0. 없으면 Homebrew 로 설치(묻지 않음)하고 PATH 에 넣은 뒤 0, Homebrew 가 없거나 실패하면 1
ks_ensure_age() {
  if command -v age > /dev/null && command -v age-keygen > /dev/null; then
    return 0
  fi
  local brew=${commands[brew]:-} b
  if [[ -z $brew ]]; then
    for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do
      if [[ -x $b ]]; then
        brew=$b
        break
      fi
    done
  fi
  [[ -n $brew ]] || return 1
  print 'age 가 없어 Homebrew 로 설치 (brew install age)'
  HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_ENV_HINTS=1 "$brew" install age > /dev/null 2>&1 || return 1
  # brew 가 PATH 밖에 있었으면 그 bin 을 앞에 넣어 이 프로세스와 하위 프로세스(osascript sync.js)가 찾게 함
  path=(${brew:h} $path)
  rehash
  command -v age > /dev/null && command -v age-keygen > /dev/null
}
