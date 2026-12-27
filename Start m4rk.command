#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
if [ -d core/starter ]; then entry=core/starter/launch.mjs; else entry=launch.mjs; fi
if [ -x local/runtime/bin/node ]; then exec local/runtime/bin/node "$entry" "$@"; fi
if command -v node >/dev/null 2>&1 && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||a===22&&b>=13?0:1)'; then
  exec node "$entry" "$@"
fi
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) archive=darwin-arm64.tar.gz; hash=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
  Darwin-x86_64) archive=darwin-x64.tar.gz; hash=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
  Linux-aarch64|Linux-arm64) archive=linux-arm64.tar.xz; hash=1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31 ;;
  Linux-x86_64) archive=linux-x64.tar.xz; hash=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17 ;;
  *) echo "Install Node.js 24 from nodejs.org on this computer, then try again."; exit 1 ;;
esac
echo "First start · Downloading a private Node.js runtime from nodejs.org."
mkdir -p local
stage=$(mktemp -d local/runtime-install.XXXXXX)
file="node-v24.24.0-$archive"
curl --fail --silent --show-error --proto '=https' --retry 2 -o "$stage/$file" "https://nodejs.org/dist/v24.24.0/$file"
if command -v sha256sum >/dev/null 2>&1; then sum=$(sha256sum "$stage/$file"); else sum=$(shasum -a 256 "$stage/$file"); fi
[ "${sum%% *}" = "$hash" ] || { echo "Node.js checksum mismatch. Stopping."; exit 1; }
mkdir "$stage/runtime"
tar -xf "$stage/$file" --strip-components=1 -C "$stage/runtime"
mv "$stage/runtime" local/runtime
rm "$stage/$file"
rmdir "$stage"
exec local/runtime/bin/node "$entry" "$@"
