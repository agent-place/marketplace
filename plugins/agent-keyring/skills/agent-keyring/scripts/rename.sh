#!/bin/zsh
# Bitwarden 금고 keyring 폴더 항목의 이름만 keyring/<OLD> 에서 keyring/<NEW> 로 바꾼다. 다른 칸은 그대로 둔다.
# 사용: rename.sh OLD NEW   (접두어 없이 이름만). 새 이름이 이미 있으면 멈춘다. 온라인에서만 된다
set -u
dir=${0:A:h}
(( $# == 2 )) || { print '사용: rename.sh OLD NEW'; exit 2; }
exec osascript -l JavaScript "$dir/bw.js" rename "$1" "$2"
