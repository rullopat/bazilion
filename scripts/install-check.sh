#!/usr/bin/env bash
# Runs scripts/install.sh as a new user would, on a package file, and checks what it left:
#
#   bash scripts/install-check.sh path/to/bazilion-x.y.z.tgz
#
# Everything happens in a scratch HOME with a bare environment (no Node on the PATH), on ports
# 54321 and 54322 unless BAZILION_DAEMON_PORT and BAZILION_PORT say otherwise. On macOS it then
# opens the Bazilion app once, restarts it after a crash, installs again and removes it all. On
# Linux it uses the service the installer started where systemd runs one, and starts and stops
# `bazilion dashboard` elsewhere. Under a service it also ends the daemon alone, which the
# service must answer by starting Bazilion again.
#
# On both it then updates Bazilion as **Update now** does (`bazilion update`), against a stand-in
# registry (scripts/release-registry.mjs, port 54323 unless BAZILION_REGISTRY_PORT says
# otherwise) that offers the same package under the next version numbers: one release that
# works, which must be running afterwards, one whose daemon does not start, after which the
# release before it must be back, and one that is slow to start: Bazilion is stopped while it
# starts, which must put nothing back, and the next start must go on with the update.
#
# Opening the app opens the default browser signed in, and a browser keeps cookies per host, not
# per port: on a computer where you use Bazilion, that session would replace yours. CI opens it;
# on your own Mac set SKIP_OPENING_APP=1.

set -euo pipefail

package="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
root="$(cd "$(dirname "$0")/.." && pwd)"
web_port="${BAZILION_PORT:-54322}"
daemon_port="${BAZILION_DAEMON_PORT:-54321}"
registry_port="${BAZILION_REGISTRY_PORT:-54323}"
web="http://127.0.0.1:${web_port}"
registry_url="http://127.0.0.1:${registry_port}"
scratch="$(mktemp -d)"
user_home="${scratch}/home"
mkdir -p "$user_home"
dashboard=""
registry=""
# Set once the stand-in registry runs: the installer and Bazilion are then pointed at it.
use_registry=""
# Whatever happens, nothing is left running or registered.
cleanup() {
  if [ -x "${user_home}/.local/bin/bazilion" ]; then
    if [ "$(uname -s)" = Darwin ]; then
      bazilion app remove >/dev/null 2>&1 || true
    else
      bazilion service remove >/dev/null 2>&1 || true
    fi
  fi
  [ -n "$dashboard" ] && kill "$dashboard" 2>/dev/null || true
  [ -n "$registry" ] && kill "$registry" 2>/dev/null || true
  # A check that failed may have left a Bazilion of this install behind, which nothing watches.
  pkill -9 -f "$(basename "$scratch")/home/.local/share/bazilion/" 2>/dev/null || true
  rm -rf "$scratch"
}
trap cleanup EXIT

step() { printf '\n--- %s\n' "$1"; }
fail() {
  printf '\nFAILED: %s\n' "$1" >&2
  [ -d "${user_home}/Library/Logs/Bazilion" ] && tail -n 40 "${user_home}"/Library/Logs/Bazilion/*.log >&2 || true
  [ -f "${scratch}/dashboard.log" ] && tail -n 40 "${scratch}/dashboard.log" >&2 || true
  [ -f "${scratch}/registry.log" ] && tail -n 10 "${scratch}/registry.log" >&2 || true
  exit 1
}
# Bazilion's command as the installer left it, in the scratch HOME and a bare environment; it
# talks to the daemon on the port of this check.
bazilion() {
  env -i HOME="$user_home" USER="${USER:-runner}" PATH=/usr/bin:/bin:/usr/sbin:/sbin LANG=en_US.UTF-8 \
    BAZILION_SERVER="http://127.0.0.1:${daemon_port}" \
    ${use_registry:+npm_config_registry="$registry_url"} \
    "${user_home}/.local/bin/bazilion" "$@"
}
run_installer() {
  env -i HOME="$user_home" USER="${USER:-runner}" PATH=/usr/bin:/bin:/usr/sbin:/sbin LANG=en_US.UTF-8 \
    BAZILION_PACKAGE="$package" BAZILION_PORT="$web_port" BAZILION_DAEMON_PORT="$daemon_port" \
    ${use_registry:+npm_config_registry="$registry_url"} \
    BAZILION_NO_OPEN=1 /bin/bash "${root}/scripts/install.sh"
}
wait_until() { # seconds, description, command…
  local seconds="$1" what="$2"
  shift 2
  for _ in $(seq 1 "$seconds"); do
    "$@" >/dev/null 2>&1 && return 0
    sleep 1
  done
  fail "$what"
}
answers() { curl -sf -o /dev/null "$web/login"; }
down() { ! curl -s -o /dev/null "$web/login"; }
daemon_down() { ! curl -s -o /dev/null "http://127.0.0.1:${daemon_port}/api/health"; }
# How many browsers are signed in, and whether one more is than before.
browser_sessions() { bazilion session list | grep -c 'last seen' || true; }
signed_in_since() { [ "$(browser_sessions)" -gt "$1" ]; }
# A sign-in link signs a browser in once: then it is refused.
check_link() {
  local link="$1" jar="${scratch}/cookies"
  case "$link" in "${web}/api/login/link?code="*) ;; *) fail "no sign-in link: $link" ;; esac
  # It answers with a page that goes on to the first page by itself.
  curl -s -c "$jar" -w '\n%{http_code}\n' "$link" >"${scratch}/signed-in" ||
    fail "the sign-in link did not answer"
  [ "$(tail -n 1 "${scratch}/signed-in")" = 200 ] &&
    grep -q '<meta http-equiv="refresh" content="0; url=/welcome">' "${scratch}/signed-in" ||
    fail "the sign-in link did not sign in"
  [ "$(curl -s -o /dev/null -b "$jar" -w '%{http_code}' "${web}/welcome")" = 200 ] ||
    fail "the session from the link did not open /welcome"
  [ "$(curl -s -o /dev/null -w '%{redirect_url}' "$link")" = "${web}/login?error=link" ] ||
    fail "a used sign-in link was accepted again"
}

# The stand-in registry, run by the Node the installer brought: the package itself, a next
# release that works, one after it whose daemon does not start and one that is slow to start.
# Nothing is newer at first.
start_registry() {
  local releases="${scratch}/releases"
  bash "${root}/scripts/repack-release.sh" "$package" "$next" "$releases" >/dev/null
  bash "${root}/scripts/repack-release.sh" "$package" "$broken" "$releases" broken >/dev/null
  bash "${root}/scripts/repack-release.sh" "$package" "$slow" "$releases" slow >/dev/null
  "${user_home}/.local/share/bazilion/node/bin/node" "${root}/scripts/release-registry.mjs" \
    "$registry_port" "$package" "${releases}/bazilion-${next}.tgz" \
    "${releases}/bazilion-${broken}.tgz" "${releases}/bazilion-${slow}.tgz" \
    >"${scratch}/registry.log" 2>&1 &
  registry=$!
  wait_until 30 "the stand-in registry did not start" curl -sf -o /dev/null "${registry_url}/bazilion/latest"
  latest_is "$version"
  use_registry=1
}
latest_is() { curl -sf -o /dev/null -X POST "${registry_url}/latest/$1" || fail "the registry did not take $1 as the latest"; }
# Bazilion runs, pointed at the stand-in registry: update it as Update now does.
check_updates() {
  local said
  step "a newer release is found and installed"
  latest_is "$next"
  said="$(bazilion update --check 2>&1)" || fail "update --check failed: $said"
  printf '%s\n' "$said" | grep -q "Bazilion ${next} is out; this is ${version}" ||
    fail "the newer release was not found: $said"
  bazilion update --yes || fail "the update to ${next} failed"
  [ "$(bazilion --version)" = "$next" ] || fail "after the update the installed version is not ${next}"
  wait_until 120 "Bazilion does not answer after the update" answers
  [ "$(bazilion update --check)" = "Bazilion ${next} is the newest release." ] ||
    fail "after the update Bazilion does not say it is the newest release"
  # Now the process that was started first only watches the Bazilion it started.
  crash_after_update

  step "a release that does not start is put back"
  latest_is "$broken"
  if said="$(bazilion update --yes 2>&1)"; then fail "the update to a release that does not start succeeded"; fi
  printf '%s\n' "$said" | grep -q "Bazilion ${broken} did not start, so ${next} is back" ||
    fail "the failed update did not say that ${next} is back: $said"
  [ "$(bazilion --version)" = "$next" ] || fail "after the failed update the installed version is not ${next}"
  wait_until 120 "Bazilion does not answer after the failed update" answers

  # `stop_bazilion` and `start_bazilion` are what stops and starts Bazilion where this runs.
  step "an update stopped while the release starts goes on at the next start"
  local kept="${user_home}/.local/share/bazilion/lib/node_modules/.bazilion-previous" asking
  latest_is "$slow"
  # Without the function, so that $! is the command itself, which waits until it is ended.
  env -i HOME="$user_home" PATH=/usr/bin:/bin BAZILION_SERVER="http://127.0.0.1:${daemon_port}" \
    "${user_home}/.local/bin/bazilion" update --yes >"${scratch}/update.log" 2>&1 &
  asking=$!
  wait_until 120 "the update did not get as far as starting ${slow}" update_is starting
  stop_bazilion
  kill "$asking" 2>/dev/null || true
  wait "$asking" 2>/dev/null || true
  wait_until 60 "Bazilion did not stop" down
  [ "$(bazilion --version)" = "$slow" ] || fail "stopping Bazilion took ${slow} away again"
  [ -d "$kept" ] || fail "${next} is no longer kept, though ${slow} never answered"
  update_is starting || fail "the stopped update is no longer on its way: $(cat "${user_home}/.bazilion/update.json")"
  start_bazilion
  wait_until 180 "the update to ${slow} was not gone on with" update_is done
  wait_until 120 "Bazilion does not answer after the update that was stopped" answers
  wait_until 60 "${next} is still kept after ${slow} answered" gone "$kept"
  [ "$(bazilion update --check)" = "Bazilion ${slow} is the newest release." ] ||
    fail "after the update that was stopped Bazilion does not say it is the newest release"
}
# What a service does about its process being killed after an update; nothing where none runs.
crash_after_update() { :; }
# Where a service keeps Bazilion running: the daemon dies, `bazilion dashboard` ends with it
# (the web UI is of no use alone), and the service starts both again.
check_daemon_restart() {
  step "a daemon that dies is started again, $1"
  local was
  was="$(cat "${user_home}/.bazilion/daemon.pid")"
  kill -9 "$was"
  wait_until 90 "Bazilion did not come back after its daemon died" another_daemon_than "$was"
}
another_daemon_than() {
  local now
  now="$(cat "${user_home}/.bazilion/daemon.pid")"
  [ -n "$now" ] && [ "$now" != "$1" ] && answers &&
    curl -sf -o /dev/null "http://127.0.0.1:${daemon_port}/api/health"
}
gone() { [ ! -e "$1" ]; }
# What `update.json` in the home says of the update to the slow release.
update_is() {
  grep -q "\"to\": \"${slow}\"" "${user_home}/.bazilion/update.json" &&
    grep -q "\"state\": \"$1\"" "${user_home}/.bazilion/update.json"
}

step "install"
output="$(run_installer 2>&1)" || {
  printf '%s\n' "$output"
  fail "the installer failed"
}
printf '%s\n' "$output"
version="$(tar -xzOf "$package" package/package.json | sed -n 's/.*"version": "\(.*\)".*/\1/p')"
[ "$(bazilion --version)" = "$version" ] || fail "the installed version is not the package's"
IFS=. read -r major minor patch <<<"$version"
next="${major}.${minor}.$((patch + 1))"
broken="${major}.${minor}.$((patch + 2))"
slow="${major}.${minor}.$((patch + 3))"

if [ "$(uname -s)" = Darwin ]; then
  app="${user_home}/Applications/Bazilion.app"
  check_link "$(printf '%s\n' "$output" | grep -o "${web}/api/login/link?code=[A-Za-z0-9_-]*")"
  /usr/bin/codesign --verify --deep --strict "$app" || fail "the app's signature does not verify"
  label="$(sed -n 's/.*"label": "\(.*\)".*/\1/p' "${app}/Contents/Resources/bazilion-app.json")"
  service="gui/$(id -u)/${label}"
  launchctl print "$service" | grep -q 'state = running' || fail "the service is not running"

  if [ "${SKIP_OPENING_APP:-}" != 1 ]; then
    step "the app starts a stopped Bazilion"
    sessions_before="$(browser_sessions)"
    launchctl kill SIGTERM "$service"
    wait_until 30 "Bazilion did not stop" down
    open -a "$app"
    wait_until 120 "opening the app did not start Bazilion" answers

    # The app runs `bazilion open`, which has the system open the sign-in link: the browser that
    # opens trades it for a session.
    step "the app opens the browser signed in"
    wait_until 120 "the browser the app opened was not signed in" signed_in_since "$sessions_before"
  fi

  step "a crash is restarted"
  launchctl kill SIGKILL "$service"
  sleep 2
  wait_until 60 "the service did not come back after a crash" answers
  check_daemon_restart "as installed"

  step "uninstall waits for the app to go"
  if bazilion uninstall --yes 2>"${scratch}/uninstall.err"; then fail "uninstall ran beside the app"; fi
  grep -q 'bazilion app remove' "${scratch}/uninstall.err" || fail "uninstall did not say what to do"

  step "install again (an update)"
  # From here on with the stand-in registry, which the service then looks for releases in.
  start_registry
  output="$(run_installer 2>&1)" || {
    printf '%s\n' "$output"
    fail "the second install failed"
  }
  check_link "$(printf '%s\n' "$output" | grep -o "${web}/api/login/link?code=[A-Za-z0-9_-]*")"

  # launchd starts a service only once it has ended: the stop waits for that.
  stopped() { launchctl print "$service" | grep -q 'state = not running'; }
  stop_bazilion() {
    launchctl kill SIGTERM "$service"
    wait_until 90 "the service did not stop" stopped
  }
  start_bazilion() { launchctl kickstart "$service"; }
  # After an update the service's process only watches the Bazilion it started, which runs
  # in a process group of its own. Killed, it must take that Bazilion with it: launchd ends
  # only the service's own group, and a Bazilion left running would be in the way of the
  # service when it starts again.
  crash_after_update() {
    step "a crash after an update is restarted"
    local was
    was="$(cat "${user_home}/.bazilion/daemon.pid")"
    launchctl kill SIGKILL "$service"
    wait_until 90 "Bazilion did not come back after the crash" another_daemon_than "$was"
    launchctl print "$service" | grep -q 'state = running' ||
      fail "the service does not run after a crash that followed an update"
  }
  check_updates
  check_daemon_restart "after the updates"
  launchctl print "$service" | grep -q 'state = running' || fail "the service is not running after the updates"

  step "remove"
  bazilion app remove
  wait_until 30 "Bazilion still answers after app remove" down
  if launchctl print "$service" >/dev/null 2>&1; then fail "the service is still loaded"; fi
  [ ! -e "$app" ] || fail "the app is still there"
elif bazilion service status 2>/dev/null | grep -q ', running'; then
  # systemd runs services for this user: the installer started Bazilion as one.
  check_link "$(printf '%s\n' "$output" | grep -o "${web}/api/login/link?code=[A-Za-z0-9_-]*")"

  check_daemon_restart "as installed"

  step "uninstall waits for the service to go"
  if bazilion uninstall --yes 2>"${scratch}/uninstall.err"; then fail "uninstall ran beside the service"; fi
  grep -q 'bazilion service remove' "${scratch}/uninstall.err" || fail "uninstall did not say what to do"

  step "install again (an update)"
  # From here on with the stand-in registry, which the service then looks for releases in.
  start_registry
  output="$(run_installer 2>&1)" || {
    printf '%s\n' "$output"
    fail "the second install failed"
  }
  check_link "$(printf '%s\n' "$output" | grep -o "${web}/api/login/link?code=[A-Za-z0-9_-]*")"

  # Taking the service away stops it as systemd stops any service; making it starts it.
  stop_bazilion() { bazilion service remove >/dev/null; }
  start_bazilion() {
    bazilion service install --port "$web_port" --daemon-port "$daemon_port" >/dev/null
  }
  check_updates
  check_daemon_restart "after the updates"
  bazilion service status | grep -q ', running' || fail "the service is not running after the updates"

  step "remove"
  bazilion service remove
  wait_until 30 "Bazilion still answers after service remove" down
  if bazilion service status | grep -q ', running'; then fail "the service still runs"; fi
else
  step "dashboard"
  start_registry
  start_bazilion() {
    # Without the function, so that $! is the dashboard itself (env and the command exec into it).
    env -i HOME="$user_home" PATH=/usr/bin:/bin npm_config_registry="$registry_url" \
      "${user_home}/.local/bin/bazilion" dashboard --no-open \
      --port "$web_port" --daemon-port "$daemon_port" >>"${scratch}/dashboard.log" 2>&1 &
    dashboard=$!
  }
  stop_bazilion() {
    kill "$dashboard"
    wait "$dashboard" || true
    dashboard=""
  }
  start_bazilion
  wait_until 120 "the dashboard did not start" answers
  check_link "$(bazilion open --print --port "$web_port" --daemon-port "$daemon_port")"

  check_updates

  # After an update the dashboard only watches the Bazilion it started. Killed, it must take
  # that Bazilion with it.
  step "a dashboard that is killed after an update takes Bazilion with it"
  kill -9 "$dashboard"
  wait "$dashboard" 2>/dev/null || true
  dashboard=""
  wait_until 30 "Bazilion runs on without its dashboard" down
  wait_until 30 "the daemon runs on without its dashboard" daemon_down
  start_bazilion
  wait_until 120 "the dashboard did not start again" answers

  step "stop"
  stop_bazilion
  wait_until 30 "the dashboard did not stop" down
fi

bazilion uninstall --all --yes
printf '\nThe install checks passed.\n'
