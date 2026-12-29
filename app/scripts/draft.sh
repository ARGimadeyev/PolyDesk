#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
version=$(jq -er '.version | select(test("^[0-9]+[.][0-9]+[.][0-9]+-beta[.][0-9]+$"))' app/package.json)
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
# Resolve a single draft by the build SHA. An edited draft can have an untagged-* placeholder.
record=$(gh api --paginate "$repo/releases" | jq -r --arg name "PolyDesk $version" --arg tag "$tag" \
  '.[] | select(.draft and (.name==$name or .tag_name==$tag)) | [.id,.target_commitish] | @tsv')
[[ "$record" != *$'\n'* ]]
read -r id current <<<"$record"
[[ "$id" =~ ^[0-9]+$ && "$current" =~ ^[a-f0-9]{40}$ ]] || { echo 'Не найден черновик нужной версии.' >&2; exit 1; }
if [[ "$current" != "$target" ]]; then
  test -n "${VERIFY_SHA:-}"
  git merge-base --is-ancestor "$target" "$current"
  git merge-base --is-ancestor "$current" HEAD
  git -C .. diff --exit-code --stat "$target" "$current" -- . ':!docs/changes.md' ':!docs/release.md' ':!app/scripts/draft.sh' ':!.github/workflows/beta.yml'
  target=$current
fi
endpoint="$repo/releases/$id"
gh api "$endpoint" > ../release.json
jq '{html_url,tag_name,draft,prerelease,target_commitish,assets:[.assets[].name]}' ../release.json
jq -e --arg sha "$target" 'select(.draft and .prerelease and .target_commitish==$sha) | .assets' \
   ../release.json > ../assets.json
diff -u <(sha256sum "${expected[@]}" SHA256SUMS | sort) \
  <(jq -r '.[] | (.digest | sub("^sha256:";"")) + "  " + .name' ../assets.json | sort)
echo 'SHA-256 установщиков и SHA256SUMS совпадают с GitHub.'
metadata() {
  jq -e --rawfile notes ../docs/beta.md --arg tag "$1" --arg sha "$target" \
    'def clean: gsub("\r";"") | sub("\n+$";"");
     select(.draft and .prerelease and .target_commitish==$sha and .tag_name==$tag and
       ((.body // "")|clean)==($notes|clean)) | .html_url' ../release.json
}
# Repair only the explicitly identified placeholder, after verifying the build,
# every asset and the notes. Never replace a tag or edit a published release.
placeholder=$(git log -1 --format='%(trailers:key=Restore-Draft-Tag,valueonly)')
if [[ -n "${VERIFY_SHA:-}" && -n "$placeholder" && $(jq -r .tag_name ../release.json) != "$tag" ]]; then
  [[ "$placeholder" =~ ^untagged-[a-f0-9]+$ ]]
  metadata "$placeholder"
  if git show-ref --verify --quiet "refs/tags/$tag"; then exit 1; fi
  # The workflow has already checked that the application and packaging
  # inputs at the branch tip are identical to the chosen build.
  target=$GITHUB_SHA
  gh api -X PATCH "$endpoint" -F draft=true -F prerelease=true -f tag_name="$tag" \
    -f target_commitish="$target" --silent
  gh api "$endpoint" > ../release.json
  diff -u <(jq -r '.[] | [.id,.name,.digest] | @tsv' ../assets.json | sort) \
    <(jq -r '.assets[] | [.id,.name,.digest] | @tsv' ../release.json | sort)
fi
metadata "$tag" || { echo "Не совпали описание или тег черновика." >&2; exit 1; }
jq '{tag_name,draft,prerelease,target_commitish}' ../release.json
