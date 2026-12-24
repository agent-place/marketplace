#!/bin/bash
# keyring 앱 묶음 universal 빌드(arm64 + x86_64, macOS 12.0 이상, ad-hoc + hardened runtime)
#   build.sh              scripts/mac/AgentKeyring.app 생성(배포 앱 묶음, 실행 파일 Contents/MacOS/keyring)
#   build.sh --test OUT   시험 빌드(-D KS_TEST) 묶음을 OUT 에 생성. OUT 은 .app 으로 끝나야 하고 scripts/ 안이면 거부
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPTS=$(cd "$HERE/.." && pwd)
SRC=$HERE/src
OUT=$HERE/AgentKeyring.app
FLAGS=()

if [ "${1:-}" = "--test" ]; then
  [ $# -eq 2 ] || { echo "사용법: build.sh [--test OUT]" >&2; exit 1; }
  OUT=$2
  case "$OUT" in /*) ;; *) OUT=$PWD/$OUT ;; esac
  OUT=$(cd "$(dirname "$OUT")" 2>/dev/null && pwd)/$(basename "$OUT") || { echo "OUT 폴더가 없음" >&2; exit 1; }
  case "$OUT" in
    *.app) ;;
    *) echo "OUT 이름은 .app 으로 끝나야 함: $OUT" >&2; exit 1 ;;
  esac
  case "$OUT" in
    "$SCRIPTS"/*) echo "시험 빌드는 scripts/ 밖에 만들어야 함: $OUT" >&2; exit 1 ;;
  esac
  FLAGS=(-D KS_TEST)
elif [ $# -ne 0 ]; then
  echo "사용법: build.sh [--test OUT]" >&2; exit 1
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
for arch in arm64 x86_64; do
  swiftc -O -swift-version 5 ${FLAGS[@]+"${FLAGS[@]}"} -target "$arch-apple-macos12.0" "$SRC"/*.swift -o "$TMP/keyring-$arch"
done
APP=$TMP/AgentKeyring.app
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
lipo -create "$TMP/keyring-arm64" "$TMP/keyring-x86_64" -output "$APP/Contents/MacOS/keyring"
chmod 755 "$APP/Contents/MacOS/keyring"
cp "$HERE/bundle/Info.plist" "$APP/Contents/Info.plist"
for lp in en ko; do
  mkdir -p "$APP/Contents/Resources/$lp.lproj"
  cp "$HERE/bundle/$lp.lproj/InfoPlist.strings" "$APP/Contents/Resources/$lp.lproj/InfoPlist.strings"
done
codesign -s - -o runtime -f "$APP"
codesign -v --strict "$APP"
rm -rf "$OUT"
mv "$APP" "$OUT"
echo "빌드 완료: $OUT"
