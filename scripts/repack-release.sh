#!/usr/bin/env bash
# Makes a package file that says it is another release, for the update checks
# (scripts/install-check.sh): the same Bazilion under another version number.
#
#   bash scripts/repack-release.sh <package.tgz> <version> <folder> [how]
#
# It writes <folder>/bazilion-<version>.tgz. `how` makes a release that fails, or is slow:
#   broken     its daemon ends as soon as it starts
#   upgrades   its daemon upgrades the database (a table more), then ends
#   slow       its daemon waits twenty seconds before it starts
#
# The version is in package.json, npm-shrinkwrap.json and, built in, in dist/cli.js and
# dist/daemon.js.

set -euo pipefail

package="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
version="$2"
mkdir -p "$3"
out="$(cd "$3" && pwd)"
how="${4:-}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

tar -xzf "$package" -C "$work"
cd "$work/package"
was="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' package.json)"
[ -n "$was" ] || { echo "no version in package.json" >&2; exit 1; }
# -i.bak works with both the BSD and the GNU sed.
sed -i.bak "s/^  \"version\": \"${was}\",\$/  \"version\": \"${version}\",/" package.json
# The shrinkwrap names it too, as a release's does (scripts/shrinkwrap.mjs).
if [ -f npm-shrinkwrap.json ]; then
  node -e '
    const fs = require("node:fs")
    const lock = JSON.parse(fs.readFileSync("npm-shrinkwrap.json", "utf8"))
    lock.version = lock.packages[""].version = process.argv[1]
    fs.writeFileSync("npm-shrinkwrap.json", `${JSON.stringify(lock, null, 2)}\n`)
  ' "$version"
fi
for file in dist/cli.js dist/daemon.js; do
  grep -q "^  version: \"${was}\",\$" "$file" || { echo "no version in $file" >&2; exit 1; }
  sed -i.bak "s/^  version: \"${was}\",\$/  version: \"${version}\",/" "$file"
done

stop='throw new Error("this release does not start (made by scripts\/repack-release.sh)");'
case "$how" in
  '') ;;
  broken)
    sed -i.bak "2s/^/${stop}\\
/" dist/daemon.js
    ;;
  slow)
    sed -i.bak '2s/^/await new Promise((resolve) => setTimeout(resolve, 20000));\
/' dist/daemon.js
    ;;
  upgrades)
    last="$(ls dist/migrations | sort | tail -n 1)"
    next="$(printf '%03d' $((10#${last%%-*} + 1)))"
    table='CREATE TABLE update_check (id INTEGER PRIMARY KEY);'
    printf '%s\n' "$table" >"dist/migrations/${next}-update-check.sql"
    printf '\n%s\n' "$table" >>dist/schema.sql
    grep -q '^recoverJobs(resolvePaths());$' dist/daemon.js || { echo "no place to stop the daemon" >&2; exit 1; }
    sed -i.bak "s/^recoverJobs(resolvePaths());\$/${stop}/" dist/daemon.js
    ;;
  *) echo "unknown: $how" >&2; exit 2 ;;
esac
find . -name '*.bak' -delete

# COPYFILE_DISABLE: on macOS, tar would otherwise add a ._ file beside each file.
COPYFILE_DISABLE=1 tar -czf "${out}/bazilion-${version}.tgz" -C "$work" package
echo "${out}/bazilion-${version}.tgz"
