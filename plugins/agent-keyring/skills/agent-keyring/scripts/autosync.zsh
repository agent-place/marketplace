# Bitwarden 이나 동기화 폴더가 연결돼 있으면(config.json 의 bitwarden.server · folder.path) sync.sh 로 동기화하고 끝날 때까지 기다린다. save.sh · edit.sh · rename.sh · delete.sh · import.sh · migrate.sh 가 source 한다(호출한 스크립트의 $dir 사용)
# 출력은 "== 자동 동기화 ==" 아래에 동기화 결과(승인 대기 · 실패 줄 포함)를 그대로 붙인다. 에이전트는 references/sync.md 의 출력 규칙을 따른다
# 결과는 sync.sh 가 ${XDG_CONFIG_HOME:-~/.config}/agent-keyring/last-sync.log 에도 남긴다(값은 출력하지 않음).
# 동기화가 실패해도 0 을 돌려준다(저장 · 이름 변경 · 삭제 자체는 끝났으므로 호출한 스크립트의 결과를 바꾸지 않음)
# 잠금(Touch ID)을 쓰고 잠겨 있으면 동기화하지 않고 "잠겨 있어 동기화를 건너뜀" 한 줄(표준 오류)만 낸다. 자동 동기화는 Touch ID 창을 띄우지 않는다(KS_NO_PROMPT=1)
ks_autosync() {
  local conf_dir=${KS_CONF_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/agent-keyring}
  [[ ! -e $conf_dir && -d ${conf_dir:h}/keychain-secrets ]] && mv "${conf_dir:h}/keychain-secrets" "$conf_dir"
  [[ -r $conf_dir/config.json ]] || return 0
  local on
  on=$(osascript -l JavaScript -e 'function run(a) { const c = JSON.parse(a[0]); return String(!!((c.bitwarden && c.bitwarden.server) || (c.folder && c.folder.path)) && c.autoSync !== false); }' "$(<$conf_dir/config.json)" 2> /dev/null)
  [[ $on == true ]] || return 0
  if [[ $(ks_lock_state) == locked ]]; then
    print -u2 '잠겨 있어 동기화를 건너뜀'
    return 0
  fi
  print '== 자동 동기화 =='
  KS_NO_PROMPT=1 zsh "$dir/sync.sh" < /dev/null 2>&1
  return 0
}
