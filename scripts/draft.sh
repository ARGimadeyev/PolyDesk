#!/usr/bin/env bash
set -euo pipefail
version=$(jq -er '.version | select(test("^[0-9]+[.][0-9]+[.][0-9]+-beta[.][0-9]+$"))' package.json)
tag="v$version"
cd installers
expected=("PolyDesk-$version-"{linux-amd64.deb,linux-x64.AppImage,win-x64.exe,mac-x64.dmg,mac-arm64.dmg})
diff -u <(printf '%s\n' "${expected[@]}" | sort) <(find . -mindepth 1 -printf '%P\n' | sort)
for file in "${expected[@]}"; do
  test -s "$file" && test -f "$file" && ! test -L "$file" || exit 1
done
sha256sum "${expected[@]}" > SHA256SUMS
sha256sum --check SHA256SUMS
if [[ ${1:-} == --check ]]; then exit 0; fi
repo="repos/$GITHUB_REPOSITORY"
test "$(gh api "$repo/commits/beta-release" --jq .sha)" = "$GITHUB_SHA"
target=${VERIFY_SHA:-$GITHUB_SHA}
[[ "$target" =~ ^[a-f0-9]{40}$ ]]
if [[ -z "${VERIFY_SHA:-}" ]]; then
  existing=$(gh api --paginate "$repo/releases" --jq '.[].tag_name')
  if grep -Fxq "$tag" <<<"$existing"; then
    echo "Уже существует $tag. Проверьте релиз и вложения перед повтором." >&2
    exit 1
  fi
  gh release create "$tag" --draft --prerelease --target "$target" \
    --title "PolyDesk $version" --notes-file ../docs/beta.md "${expected[@]}" SHA256SUMS
fi
# Read by ID to avoid stale release-list metadata immediately after an upload.
id=$(gh api --paginate "$repo/releases" | jq -r --arg sha "$target" --arg name "PolyDesk $version" --arg tag "$tag" \
  '.[] | select(.draft and .target_commitish==$sha and (.name==$name or .tag_name==$tag)) | .id')
[[ "$id" =~ ^[0-9]+$ ]] || { echo 'Не найден единственный черновик нужной версии и коммита.' >&2; exit 1; }
endpoint="$repo/releases/$id"
gh api "$endpoint" > ../release.json
jq '{html_url,tag_name,draft,prerelease,target_commitish,assets:[.assets[].name]}' ../release.json
jq -e --arg sha "$target" 'select(.draft and .prerelease and .target_commitish==$sha) | .assets' \
   ../release.json > ../assets.json
diff -u <(sha256sum "${expected[@]}" SHA256SUMS | sort) \
  <(jq -r '.[] | (.digest | sub("^sha256:";"")) + "  " + .name' ../assets.json | sort)
echo 'SHA-256 установщиков и SHA256SUMS совпадают с GitHub.'
metadata() {
  jq -e --rawfile notes ../docs/beta.md --arg tag "$tag" --arg sha "$target" \
    'def clean: gsub("\r";"") | sub("\n+$";"");
     select(.draft and .prerelease and .target_commitish==$sha and .tag_name==$tag and
       ((.body // "")|clean)==($notes|clean)) | .html_url' ../release.json
}
metadata || { echo "Не совпали описание или тег черновика." >&2; exit 1; }
