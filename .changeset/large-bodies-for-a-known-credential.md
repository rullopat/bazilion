---
"bazilion": patch
---

Fixed: **the web UI takes a large request only from someone signed in.** The web server reads a request's body before it passes it on to the daemon, up to 64 KiB without a credential and up to 64 MiB with one, for attachments. Any session cookie or `Authorization` header counted as a credential, made up or not, so whoever could reach the web UI could have it hold 64 MiB per request without ever signing in. A body over 64 KiB is now taken only once the daemon has said that the credential is one it knows, which it is asked before the rest of the body is read; a request with a made-up one gets the daemon's 401 and nothing of it is kept. Requests up to 64 KiB, and everything a signed-in page does, go as before.
