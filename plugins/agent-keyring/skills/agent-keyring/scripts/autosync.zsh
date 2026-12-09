# 셋업에서 자동 동기화를 켰으면 sync.sh 를 실행하고 끝날 때까지 기다린다. save.sh · rename.sh · delete.sh · import.sh · migrate.sh 가 source 한다(호출한 스크립트의 $dir 사용)
# 출력은 "== 자동 동기화 ==" 아래에 동기화 결과(승인 대기 · 실패 줄 포함)를 그대로 붙인다. 에이전트는 references/sync.md 의 출력 규칙을 따른다
# 결과는 sync.sh 가 ${XDG_CONFIG_HOME:-~/.config}/agent-keyring/last-sync.log 에도 남긴다(값은 출력하지 않음).
# 동기화가 실패해도 0 을 돌려준다(저장 · 이름 변경 · 삭제 자체는 끝났으므로 호출한 스크립트의 결과를 바꾸지 않음)
ks_autosync() {
  local conf_dir=${XDG_CONFIG_HOME:-$HOME/.config}/agent-keyring
  [[ ! -e $conf_dir && -d ${conf_dir:h}/keychain-secrets ]] && mv "${conf_dir:h}/keychain-secrets" "$conf_dir"
  [[ -r $conf_dir/config.json ]] || return 0
  local on
  on=$(osascript -l JavaScript -e 'function run(a) { const c = JSON.parse(a[0]); const s = c.sync || {}; return String(!!s.method && s.method !== "none" && s.autoPush !== false); }' "$(<$conf_dir/config.json)" 2> /dev/null)
  [[ $on == true ]] || return 0
  print '== 자동 동기화 =='
  zsh "$dir/sync.sh" < /dev/null 2>&1
  return 0
}

# Bitwarden 저장소(config.json 의 store 가 bitwarden)에서는 키체인 항목을 바꾸는 명령(저장 · 이름 변경 · 삭제 · 가져오기 · 옮기기)을 멈춘다.
# 키체인에 쓰면 Bitwarden 목록에 나오지 않기 때문이다. Bitwarden 쓰기는 2단계에서 지원한다. 이 파일을 source 할 때 바로 확인한다
ks_block_bitwarden() {
  local f=${KS_CONF_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/agent-keyring}/config.json
  [[ -r $f ]] && grep -qE '"store"[[:space:]]*:[[:space:]]*"bitwarden"' "$f" || return 0
  print -u2 '저장소가 Bitwarden 입니다. 아직 키링에서 Bitwarden 항목을 저장 · 변경 · 삭제할 수 없습니다. Bitwarden 앱에서 keyring 폴더의 항목을 고친 뒤 "키링 동기화해줘" 로 받으십시오.'
  exit 1
}
ks_block_bitwarden
