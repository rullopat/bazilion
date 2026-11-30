---
id: BAZ-118
title: "An Agent's browser without an open debugging port"
status: done
created: 2026-11-30
shipped: 2026-11-30
release: v0.71.0
---

# BAZ-118 — An Agent's browser without an open debugging port

## Outcome

Found while writing the Security guide for 0.69.0, and asked for on 2026-11-30 with 0.71.0.
Each Agent's Chrome was started with `--remote-debugging-port=0`: a port on this computer that
answers anyone, hands out the browser's address at `/json/version` and with it its pages,
cookies and logins. The guide told owners of a shared computer to switch the browser off.

## As built

- Chrome is started with `--remote-debugging-pipe`: the DevTools protocol on two file
  descriptors, and no port. No process of the browser listens anywhere.
- Playwright attaches only to a WebSocket address, and Bazilion still starts Chrome itself
  (without automation flags). So the daemon stands between the two: one WebSocket server on
  loopback per browser (`cdp-bridge.ts`), alive as long as that browser.
- The bridge answers nothing but an upgrade on a path of 32 random bytes that exists in the
  daemon's memory only: a plain request, another path, a request with an `Origin` (a web page)
  and a second client are refused. Without the secret every answer is the same empty 404.
- It lets in one client ever. When Playwright leaves, the pipe ends and Chrome quits; a Chrome
  that hangs is closed as before.
- A browser is up when it answers the bridge's own first message over the pipe; one that
  does not within a minute is reported with what it printed, as before.
- The Security guide says what is true now, and what is left: the browser's proxy, and a
  browser of your own that you attach.

## Decided while building (not asked)

- A loopback port with a secret path, not a Unix socket: Playwright is known to take the
  first, and a socket path can be too long under a test home on macOS.
- The proxy still listens on loopback without a credential: Chrome cannot send one to a proxy
  named on its command line. It fetches public addresses and holds nothing of the browser.
- Playwright's error on a failed attach is rewritten, because it names the address.
- `ws` is a dependency now, for the WebSocket server.

## Limits

- Your own running browser, attached on the address you give, is as open as you started it.
- `DEBUG=pw:*` in the daemon's environment makes Playwright print the bridge's address.
- Tried on macOS with Chrome, headless; Linux is what CI runs.

## Not done

A credential for the browser's proxy; a Unix socket in place of the loopback port.
