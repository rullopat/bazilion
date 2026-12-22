---
"bazilion": patch
---

Dependencies to their newest patch and minor releases. ws 8.23.4 fixes two ways a remote peer
could stall a WebSocket server (GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525), which the daemon uses
for the Chrome extension and an Agent's browser. Hono 5.0.5 cancels a streaming answer to a HEAD
request, which before ran on as for a GET; DOMPurify 3.5.2 hardens the sanitizer the web UI cleans
Markdown with. Also @hono/node-server 2.1.13, marked 18.4.2, typebox 1.4.10, unpdf 3.1.0,
Playwright 1.66.1 (whose own Chromium is 161; a Chromium already downloaded is used as before),
radix-ui 1.9.1, lucide-react 1.94.0 and tw-animate-css 1.5.0.
