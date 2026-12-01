---
"bazilion": patch
---

**Bazilion answers nothing that came in through Tailscale Funnel.** Funnel opens the address Tailscale Serve gives Bazilion to the whole internet, which the guide always said not to use. Now that the address is one field away, Bazilion enforces it: a request that Funnel passed on is refused at every address, signed in or not.
