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
existing=$(gh api --paginate "$repo/releases" --jq '.[].tag_name')
if grep -Fxq "$tag" <<<"$existing"; then
  echo "Уже существует $tag. Проверьте релиз и вложения перед повтором." >&2
  exit 1
fi
gh release create "$tag" --draft --prerelease --target "$GITHUB_SHA" \
  --title "PolyDesk $version" --notes-file ../docs/beta.md "${expected[@]}" SHA256SUMS
gh api "$repo/releases" > ../releases.json
jq -e --arg tag "$tag" --arg sha "$GITHUB_SHA" \
  '.[] | select(.tag_name==$tag and .draft and .prerelease and .target_commitish==$sha) | .assets' \
  ../releases.json > ../assets.json
diff -u <(sha256sum "${expected[@]}" SHA256SUMS | sort) \
  <(jq -r '.[] | (.digest | sub("^sha256:";"")) + "  " + .name' ../assets.json | sort)
