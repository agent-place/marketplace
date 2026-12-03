# 셋업에서 자동 동기화를 켰으면 sync.sh 를 백그라운드로 실행한다. save.sh · rename.sh · delete.sh 가 source 한다(호출한 스크립트의 $dir 사용)
# 결과는 sync.sh 가 ${XDG_CONFIG_HOME:-~/.config}/agent-keyring/last-sync.log 에 남긴다(값은 출력하지 않음). 실패하면 다음 목록 때 알림
ks_autosync() {
  local conf_dir=${XDG_CONFIG_HOME:-$HOME/.config}/agent-keyring
  [[ ! -e $conf_dir && -d ${conf_dir:h}/keychain-secrets ]] && mv "${conf_dir:h}/keychain-secrets" "$conf_dir"
  [[ -r $conf_dir/config.json ]] || return 0
  local on
  on=$(osascript -l JavaScript -e 'function run(a) { const c = JSON.parse(a[0]); const s = c.sync || {}; return String(!!s.method && s.method !== "none" && s.autoPush !== false); }' "$(<$conf_dir/config.json)" 2> /dev/null)
  [[ $on == true ]] || return 0
  ( "$dir/sync.sh" < /dev/null > /dev/null 2>&1 & ) > /dev/null 2>&1
  print '자동 동기화 시작 (결과: last-sync.log)'
}
