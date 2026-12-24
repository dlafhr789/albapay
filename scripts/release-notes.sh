#!/usr/bin/env bash
# 최상위 package.json의 버전에 해당하는 CHANGELOG 항목을 출력한다. 항목이 없거나 비어 있으면 실패한다.
# CI가 검사 단계에서 항목이 있는지 확인하고, 배포한 뒤 GitHub 릴리스 본문으로 쓴다.
set -euo pipefail
cd "$(dirname "$0")/.."

version="$(node -p "require('./package.json').version")"
notes="$(awk -v heading="## $version (" '
  /^## / { inside = (index($0, heading) == 1); next }
  inside { print }
' CHANGELOG.md)"

if [ -z "${notes//[[:space:]]/}" ]; then
  echo "CHANGELOG.md에 '## $version (YYYY-MM-DD)' 항목이 없습니다." >&2
  exit 1
fi
printf '%s\n' "$notes"
