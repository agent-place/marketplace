#!/bin/zsh
# 키체인 env/<NAME> 항목을 지운다. 자동 동기화를 켰으면 삭제를 다른 PC 에도 전파한다
# 사용: delete.sh NAME   (env/ 없이 이름만). 항목이 없으면 종료 코드 44
set -u
dir=${0:A:h}
source "$dir/autosync.zsh"
name=${1:?NAME 필요}
security find-generic-password -s "env/$name" > /dev/null 2>&1 || { print "없음: env/$name"; exit 44; }
security delete-generic-password -s "env/$name" > /dev/null 2>&1
print "삭제됨: env/$name"
ks_autosync
