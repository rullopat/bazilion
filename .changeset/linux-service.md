---
"bazilion": minor
---

**Bazilion in the background on Linux.** `bazilion service install` makes a systemd service of yours that runs Bazilion from login on and again when it fails, as the Bazilion app does on macOS. `bazilion service status` and `bazilion service remove` say how it is and take it away, and `bazilion open` starts it when it is stopped. The one-line installer sets it up where systemd runs services for your user, and says how to start Bazilion elsewhere.
