#!/usr/bin/env bash
# electron-builder's default AppRun may turn off the Chromium sandbox.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
tools=appimage-tools-runtime-20251108.tar.gz
curl -fsSL --retry 3 "https://github.com/electron-userland/electron-builder-binaries/releases/download/appimage%401.0.3/$tools" -o "$tmp/tools"
echo "84021a78ee214ae6fd33a2d62a92ba25542dd10bc86bf117a9b2d0bba44e7665  $tmp/tools" | sha256sum -c -
tar -xzf "$tmp/tools" -C "$tmp" ./runtimes/runtime-x64 ./linux/x64/mksquashfs
app="$tmp/AppDir"
mkdir "$app"
cp -a .work/release/linux-unpacked/. "$app/"
cp src/polydesk.png "$app/"
ln -s polydesk.png "$app/.DirIcon"
ln -s polydesk "$app/AppRun"
cat > "$app/polydesk.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=PolyDesk
Icon=polydesk
Exec=polydesk
Categories=Education;
Terminal=false
DESKTOP
version=$(node -p "require('./package.json').version")
image=".work/release/PolyDesk-$version-linux-x64.AppImage"
"$tmp/linux/x64/mksquashfs" "$app" "$tmp/payload" -all-root -noappend -no-progress -no-xattrs -comp zstd
cat "$tmp/runtimes/runtime-x64" "$tmp/payload" > "$image.tmp"
chmod 755 "$image.tmp"
mv "$image.tmp" "$image"
