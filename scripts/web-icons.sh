#!/usr/bin/env bash
# The icons Bazilion has on a phone's or tablet's home screen (apps/web/public), made from the
# logo. Run it again when apps/web/public/baziu.svg changes. Needs rsvg-convert and ImageMagick.
set -euo pipefail
cd "$(dirname "$0")/.."
logo=apps/web/public/baziu.svg
out=apps/web/public
cream='#f4f1eb' # --background of the light theme, as the manifest's background_color
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# The logo alone, for launchers that draw their own shape behind it.
rsvg-convert -w 192 -h 192 "$logo" -o "$out/icon-192.png"
rsvg-convert -w 512 -h 512 "$logo" -o "$out/icon-512.png"

# On cream to the edges. `scale` is how much of the side the logo takes.
on_cream() { # size scale file
  local inner=$(($1 * $2 / 100))
  rsvg-convert -w "$inner" -h "$inner" "$logo" -o "$tmp/logo.png"
  magick -size "$1x$1" "xc:$cream" "$tmp/logo.png" -gravity center -composite -depth 8 -strip "$3"
}
# Maskable: the system cuts its own shape out of it, at worst a circle 80% of the side wide.
on_cream 512 74 "$out/icon-maskable-512.png"
# iOS rounds the corners itself and shows no transparency.
on_cream 180 88 "$out/apple-touch-icon.png"
