---
"bazilion": patch
---

**The address other devices open Bazilion at is now a setting.** Reaching Bazilion from a phone through Tailscale Serve needed `BAZILION_PUBLIC_ORIGIN` in the environment Bazilion was started in, which the Bazilion app on macOS and the Linux service cannot be given: someone who used the installer had no way to open Bazilion on a phone. The address is now saved under **Setup → Access**, **From other devices**, or with `bazilion config set BAZILION_PUBLIC_ORIGIN https://<name>.ts.net`, and holds from the next request with nothing restarted. The variable still works and wins. A device that reaches Bazilion before the address is set is told so, and where to set it, instead of "loopback development only".
