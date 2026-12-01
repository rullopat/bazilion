---
"bazilion": patch
---

**With an address for other devices, this computer keeps its own.** Once the address was set, `http://127.0.0.1:4322` answered "not found", so `bazilion open` and the Bazilion app stopped working on the very computer Bazilion runs on. Both addresses now answer, each with sessions of its own: `__Host-` cookies over TLS at the HTTPS address, as before. A request that a gateway passed on is never taken for this computer, whatever host it names.
