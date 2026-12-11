#!/usr/bin/env bash
# Verify the published Orca macOS 12 (Monterey) x64 build on a real Mac:
# install the dmg, check the 12.0 floor, launch the app, report whether it runs.
#
# Usage:
#   bash scripts/verify-macos12-local.sh [--dmg PATH] [--repo dehengxu/orca-x] [--tag 1.4.214-x1] [--keep]
#
# Exit code: 0 = the app launched, 1 = it did not.
set -euo pipefail

REPO="${ORCA_RELEASE_REPO:-dehengxu/orca-x}"
TAG="${ORCA_RELEASE_TAG:-1.4.214-x1}"
DMG=""
KEEP=0
WORK="$(mktemp -d /tmp/orca-macos12-verify.XXXXXX)"
MOUNT_DIR="$WORK/mnt"
APP="$WORK/Orca.app"
mkdir -p "$MOUNT_DIR"

while [ $# -gt 0 ]; do
  case "$1" in
    --dmg) DMG="$2"; shift ;;
    --repo) REPO="$2"; shift ;;
    --tag) TAG="$2"; shift ;;
    --keep) KEEP=1 ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

log() { printf '\n==> %s\n' "$*"; }

cleanup() {
  hdiutil detach "$MOUNT_DIR" -quiet >/dev/null 2>&1 || true
  if [ "$KEEP" -eq 0 ]; then rm -rf "$WORK"; fi
}
trap cleanup EXIT

log "Host"
if [ "$(uname -s)" != "Darwin" ]; then
  echo "this script must run on macOS" >&2
  exit 1
fi
echo "macOS $(sw_vers -productVersion) (build $(sw_vers -buildVersion)) $(uname -m)"
if [ "$(uname -m)" != "x86_64" ]; then
  echo "note: this host is $(uname -m); the package is x64, so it runs through Rosetta 2 if installed"
fi

log "Fetch $REPO release $TAG"
if [ -z "$DMG" ]; then
  DMG="$WORK/orca-macos-x64.dmg"
  URL="https://github.com/$REPO/releases/download/$TAG/orca-macos-x64.dmg"
  echo "download: $URL"
  curl -fL --retry 3 -o "$DMG" "$URL"
else
  echo "using local dmg: $DMG"
fi
echo "size: $(stat -f%z "$DMG") bytes"
echo "sha256: $(shasum -a 256 "$DMG" | awk '{print $1}')"

log "Mount and install"
hdiutil attach "$DMG" -nobrowse -quiet -mountpoint "$MOUNT_DIR"
if [ -d "$MOUNT_DIR/Orca.app" ]; then
  cp -R "$MOUNT_DIR/Orca.app" "$APP"
else
  echo "Orca.app not found in the dmg" >&2
  ls -la "$MOUNT_DIR" >&2
  exit 1
fi
hdiutil detach "$MOUNT_DIR" -quiet >/dev/null 2>&1 || true

log "Check the macOS 12 floor"
FLOOR="$(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' "$APP/Contents/Info.plist")"
VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist")"
echo "LSMinimumSystemVersion=$FLOOR"
echo "CFBundleShortVersionString=$VERSION"
if [ "$FLOOR" != "12.0" ]; then
  echo "unexpected macOS floor: $FLOOR (expected 12.0)" >&2
  exit 1
fi
echo "arch of the app binary: $(lipo -archs "$APP/Contents/MacOS/Orca")"

log "Launch"
LOG="$WORK/orca-launch.log"
open -a "$APP" >/dev/null 2>&1 || "$APP/Contents/MacOS/Orca" >"$LOG" 2>&1 &
RUNNING=0
for _ in $(seq 1 60); do
  if pgrep -f "Orca.app/Contents/MacOS/Orca" >/dev/null 2>&1; then
    RUNNING=1
    break
  fi
  sleep 1
done
if [ "$RUNNING" -eq 1 ]; then
  echo "LAUNCH OK: the app is running on macOS $(sw_vers -productVersion)"
  pgrep -fl "Orca.app/Contents/MacOS/Orca" | head -3
  osascript -e 'tell application id "com.stablyai.orca" to quit' >/dev/null 2>&1 || pkill -f "Orca.app/Contents/MacOS/Orca" >/dev/null 2>&1 || true
  echo "app quit after the check"
else
  echo "LAUNCH FAILED: the app did not start" >&2
  [ -f "$LOG" ] && tail -40 "$LOG" >&2
  exit 1
fi

log "Result"
echo "macOS 12 package $VERSION (floor $FLOOR) launches on this Mac."
