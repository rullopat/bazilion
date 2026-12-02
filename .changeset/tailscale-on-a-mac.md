---
"bazilion": patch
---

**On a Mac, Setup → Access shows the Tailscale command that works there.** The Tailscale app keeps its command inside the app, so the `tailscale serve …` line on **From other devices** failed with "command not found"; on a Mac with Tailscale's app it now reads `/Applications/Tailscale.app/Contents/MacOS/Tailscale serve …`. The private gateway guide says so, and that Serve needs MagicDNS and HTTPS certificates turned on for your tailnet first.
