#!/bin/zsh
# Bitwarden 금고 keyring 폴더 항목을 휴지통으로 옮긴다(Bitwarden 앱의 휴지통에서 30일 안에 되살릴 수 있음).
# 사용: delete.sh NAME   (접두어 없이 이름만). 항목이 없으면 종료 코드 44. 온라인에서만 된다
set -u
dir=${0:A:h}
(( $# == 1 )) || { print '사용: delete.sh NAME'; exit 2; }
exec osascript -l JavaScript "$dir/bw.js" delete "$1"
