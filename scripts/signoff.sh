#!/usr/bin/env bash
# Sign off on this checkout's commit: run here what the CI workflow runs, then post a green
# `signoff` status to the commit on GitHub. The CI workflow runs only when asked
# (`gh workflow run ci.yml --ref <branch>`), for what needs GitHub's Linux runners: the picture
# comparison and the installer on Ubuntu.
# After https://gist.github.com/dhh/c5051aae633ff91bc4ce30528e4f0b60
#
#   pnpm signoff

set -euo pipefail

SECONDS=0
cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT="$(pwd -P)"

REPO="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
SHA="$(git rev-parse HEAD)"
NAME="$(git config user.name)"
case "$(uname -s)" in
  Darwin) SYSTEM=macOS ;;
  Linux) SYSTEM=Linux ;;
  *) SYSTEM="$(uname -s)" ;;
esac
# The image the Docker sandbox suite runs in; the sandbox never pulls one itself.
IMAGE=debian:bookworm-slim

GREEN=32; RED=31; BLUE=34
announce() { echo -e "\033[0;$2m$1\033[0m"; }
fail() { announce "$1" "$RED"; exit 1; }
step() {
  local split=$SECONDS
  announce "\n$1" "$BLUE"
  eval "$1"
  announce "$1: $((SECONDS - split)) s" "$GREEN"
}

if [[ -n "$(git status --porcelain)" ]]; then
  git status --short
  fail "Can't sign off on a checkout with changes: commit them, or set them aside."
fi
gh api "repos/$REPO/commits/$SHA" --silent 2>/dev/null ||
  fail "GitHub does not have $SHA: push it first, the status goes on that commit."
docker info >/dev/null 2>&1 || fail "The Docker sandbox suite needs Docker: start it first (on a Mac, 'colima start')."

announce "Signing off on $SHA in $REPO as $NAME, on $SYSTEM" "$GREEN"

work="$(mktemp -d)"
# Docker on a Mac runs in a VM that mounts only the folders shared with it, which the system's
# temporary folder is not: the Docker suite keeps its folders in the checkout, where one develops.
docker_tmp="$ROOT/node_modules/.cache/signoff-docker"
trap 'rm -rf -- "${work:?}" "${docker_tmp:?}"' EXIT

step "pnpm install --frozen-lockfile"
step "pnpm lint"
step "pnpm typecheck"
step "pnpm test"
step "pnpm build"
# The published CLI is a bundle; install the packed tarball and run it once.
step "(cd apps/cli && pnpm pack --pack-destination '$work') && node scripts/pack-smoke.mjs '$work'/bazilion-*.tgz"
# Pictures are compared on GitHub's Linux runners only, where their references were taken.
step "pnpm test:e2e"

docker image inspect "$IMAGE" >/dev/null 2>&1 || step "docker pull $IMAGE"
mkdir -p "$docker_tmp"
docker run --rm --pull never --mount "type=bind,source=$docker_tmp,target=/probe" "$IMAGE" true \
  >/dev/null 2>&1 ||
  fail "Docker cannot mount $docker_tmp: share the checkout's folder with Docker's VM (Colima: 'mounts' in ~/.colima/default/colima.yaml)."
step "TMPDIR='$docker_tmp' pnpm test:docker"

# On a Mac you use, the installed app must not open your browser: its 127.0.0.1 session cookie
# would replace the one of your own Bazilion.
step "SKIP_OPENING_APP=1 bash scripts/install-check.sh '$work'/bazilion-*.tgz"

gh api --method POST --silent \
  -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28" \
  "repos/$REPO/statuses/$SHA" \
  -f context=signoff -f state=success \
  -f "description=Signed off by $NAME on $SYSTEM in $SECONDS s"

announce "\nSigned off on $SHA in $SECONDS s" "$GREEN"
