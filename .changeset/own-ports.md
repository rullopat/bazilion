---
"bazilion": minor
---

**Bazilion moves to ports of its own: the web UI to 22945, the daemon to 22946.** 4321 and 4322 are the ports Astro's dev server takes by itself, so working on a website could collide with Bazilion. The new ones are away from what developer tools and local AI tools take, and below the range systems hand to outgoing connections. `bazilion dashboard` uses them from its next start. The Bazilion app on a Mac and the Linux service move when installed again (`bazilion app install`, `bazilion service install`, or the installer), and from then on name no ports, so they follow the defaults; ports you chose with `--port` and `--daemon-port` are kept. The CLI finds the daemon of its home on whatever port it runs, which the daemon now writes beside its pidfile, in `daemon.port`. After the move, open `http://127.0.0.1:22945`, and point Tailscale Serve at it: **Setup → Access** shows the command.
