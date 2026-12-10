#!/bin/zsh
# 2.x 가 키체인에 둔 keyring/<NAME> 항목(더 예전 접두어 aisecrets/ · env/ 포함)을 Bitwarden 금고 keyring 폴더로 복사한다.
# 키체인 원본은 지우지 않는다. Bitwarden 에 같은 이름이 있으면 건너뛴다. 값은 출력하지 않는다
# 사용: migrate.sh [--dry-run] [--only NAME[,NAME]]   (--dry-run: 옮길 목록만 보여 줌, --only: 고른 이름만)
set -u
dir=${0:A:h}
exec osascript -l JavaScript "$dir/bw.js" from-keychain "$@"
