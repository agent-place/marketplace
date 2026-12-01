# 키체인 keyring/<NAME> 항목(옮기기 전 예전 접두어 aisecrets/ · env/ 포함)을 모두 환경 변수로 export 한다. ~/.zshrc 에서 source 한다.
#   <NAME>_USER = 사용자 이름, <NAME>_PW = 암호, <NAME>_URL = 웹사이트, <NAME>_MEMO = 메모 (웹사이트 · 메모는 있을 때만)
# 항목을 키체인에 추가 · 삭제하면 새 셸부터 반영된다. 읽지 못한 항목과 KS_ 로 시작하는 내부용 항목은 건너뛴다
# 암호는 pw.zsh 로 읽는다(한글 · 줄바꿈 등이 든 값과 나눠 저장한 값). 읽은 뒤 그 함수들은 셸에서 지운다
() {
  local dir=${${(%):-%x}:A:h}
  local name user site memo REPLY
  source "$dir/pw.zsh"
  osascript -l JavaScript "$dir/kc.js" list 2>/dev/null | while IFS=$'\t' read -r name user site memo; do
    [[ $name =~ '^[A-Z0-9_]+$' ]] || continue
    [[ $name == KS_* ]] && continue   # KS_ 로 시작하는 이름은 스킬 내부용(동기화 키 등)
    ks_pw_read "keyring/$name" "$user" \
      || ks_pw_read "aisecrets/$name" "$user" \
      || ks_pw_read "env/$name" "$user" || continue
    export "${name}_USER=$user" "${name}_PW=$REPLY"
    [[ -n $site ]] && export "${name}_URL=$site"
    [[ -n $memo ]] && export "${name}_MEMO=$memo"
  done
  unset REPLY
  unfunction _ks_pw_part ks_pw_read ks_pw_delete_parts ks_pw_delete ks_pw_write 2> /dev/null
  unset KS_PW_CHUNK KS_PW_LINE_MAX
}
