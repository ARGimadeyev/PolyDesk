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
release=$(gh api --paginate "$repo/releases" --jq ".[] | select(.tag_name==\"$tag\") | .id")
if [[ -z "$release" ]]; then
  gh release create "$tag" --draft --prerelease --target "$GITHUB_SHA" \
    --title "PolyDesk $version" --notes-file ../docs/beta.md "${expected[@]}" SHA256SUMS
else
  # Only refresh our original unpublished Beta. Refuse other drafts, tags and edited assets.
  [[ "$release" =~ ^[0-9]+$ ]]
  endpoint="$repo/releases/$release"
  previous=2318a2312d0381c5e34ed75058e0001e5ed8d5d1
  original() {
    gh api "$endpoint" | jq -e --arg sha "$previous" --arg tag "$tag" \
      'select(.draft and .prerelease and .tag_name==$tag and .target_commitish==$sha)'
  }
  original > ../original.json
  git show "$previous:docs/beta.md" > ../original.md
  jq -e --rawfile notes ../original.md '(.body|gsub("[\r\n]+$";""))==($notes|gsub("[\r\n]+$";""))' ../original.json >/dev/null
  files=("${expected[@]}" SHA256SUMS)
  diff -u <(printf '%s\n' "${files[@]}" | sort) <(jq -r '.assets[].name' ../original.json | sort)
  mkdir ../staging
  for file in "${files[@]}"; do ln "$file" "../staging/new-$file"; done
  gh release upload "$tag" ../staging/new-*
  original > ../staged.json
  diff -u <(sha256sum "${files[@]}" | sort) \
    <(jq -r '.assets[] | select(.name|startswith("new-")) | (.digest|ltrimstr("sha256:"))+"  "+(.name|ltrimstr("new-"))' ../staged.json | sort)
  diff -u <(jq -r '.assets[] | [.id,.name,.digest] | @tsv' ../original.json | sort) \
    <(jq -r '.assets[] | select(.name|startswith("new-")|not) | [.id,.name,.digest] | @tsv' ../staged.json | sort)
  test "$(gh api "$repo/commits/beta-release" --jq .sha)" = "$GITHUB_SHA"
  asset() { jq -er --arg name "$1" '.assets[] | select(.name==$name) | .id' ../staged.json; }
  for file in "${files[@]}"; do
    gh api -X PATCH "$repo/releases/assets/$(asset "$file")" -f name="old-$file" --silent
    gh api -X PATCH "$repo/releases/assets/$(asset "new-$file")" -f name="$file" --silent
  done
  original >/dev/null
  gh api -X PATCH "$endpoint" -F draft=true -F prerelease=true -f target_commitish="$GITHUB_SHA" \
    -F body=@../docs/beta.md | jq -er --arg sha "$GITHUB_SHA" \
    'select(.draft and .prerelease and .target_commitish==$sha) | .html_url'
  for file in "${files[@]}"; do
    gh api -X DELETE "$repo/releases/assets/$(asset "$file")" --silent
  done
fi
gh api "$repo/releases" > ../releases.json
jq -e --rawfile notes ../docs/beta.md --arg tag "$tag" --arg sha "$GITHUB_SHA" \
  '.[] | select((.body|gsub("[\r\n]+$";""))==($notes|gsub("[\r\n]+$";"")) and .tag_name==$tag and .draft and .prerelease and .target_commitish==$sha) | .assets' \
  ../releases.json > ../assets.json
diff -u <(sha256sum "${expected[@]}" SHA256SUMS | sort) \
  <(jq -r '.[] | (.digest | sub("^sha256:";"")) + "  " + .name' ../assets.json | sort)
