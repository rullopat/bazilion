# Private web gateway

To use Bazilion from a laptop or phone elsewhere, publish the web UI over Tailscale Serve:
tailnet-only HTTPS in front of the loopback web listener. The daemon and the web UI both stay on
loopback. A public reverse proxy and exposing the daemon directly are not supported, and
Tailscale Funnel, which opens the same address to the whole internet, is refused: Bazilion
answers nothing that came in through it.

## Set up

Serve needs HTTPS certificates on your tailnet: in the Tailscale admin console, on the **DNS**
page, turn on MagicDNS, then **Enable HTTPS** under **HTTPS Certificates**. The computer's name
and the tailnet's name are then published in the public certificate logs.

On a Mac, the Tailscale app keeps its command inside the app, and a shell has no `tailscale`
(the standalone app adds one with **Settings → CLI integration → Install Now**). Name it first,
and add the line to `~/.zshrc` to keep it:

```sh
alias tailscale=/Applications/Tailscale.app/Contents/MacOS/Tailscale
```

1. Put Tailscale Serve in front of the web UI. It prints the address it serves:

   ```sh
   tailscale serve --bg --https=443 http://127.0.0.1:22945
   tailscale serve status --json       # must show Serve on the web port, never Funnel
   ```

2. Give Bazilion that address, on its own computer: **Setup → You and your devices**, **From other
   devices**, or

   ```sh
   bazilion config set BAZILION_PUBLIC_ORIGIN https://bazilion.example.ts.net
   ```

The address holds from the next request, with nothing restarted, and however Bazilion is started:
from a terminal, as the Bazilion app or as a service. `bazilion config rm BAZILION_PUBLIC_ORIGIN`
takes it away. It must be exact: `https://`, the name (and a port, when Serve uses another than
443), and nothing after it.

Bazilion then has two addresses:

- **This computer** keeps `http://127.0.0.1:22945`, with sessions of its own.
- **Other devices** use the HTTPS address. Their cookies are `__Host-` cookies, sent over TLS
  only, and a session of one address is not read at the other.

A request that names any other host is refused, with a line that says how to set the address. A
request that Serve passed on is never taken for this computer, whatever host it names: Serve, set
up as above, marks everything it forwards (`X-Forwarded-Host` and the like), and Bazilion lets a
request in at `127.0.0.1` only when it carries no such mark. A forwarder that adds no mark, such
as Serve's TCP forwarding, is not supported. Until the address is set, a device that reaches
Bazilion through Serve gets that refusal; while the daemon is restarting it is told to try again.

`BAZILION_PUBLIC_ORIGIN` in the daemon's environment does the same and wins over the stored address;
the daemon then does not start on a `BAZILION_DAEMON_HOST` other than loopback. A stored address is
left aside by a daemon or a web server that listens beyond loopback, and cannot be saved on such a
daemon. When the two run as separate services (`bazilion serve` with `BAZILION_DAEMON_HOST`/
`BAZILION_DAEMON_PORT`, the web server with `BAZILION_HOST`/`BAZILION_PORT`), only the daemon needs
it: the web server asks the daemon. Check from outside that ports 22945 and 22946 are not reachable
and that the HTTPS name does not resolve off the tailnet.

## Sign in

Open the HTTPS origin on a tailnet device and log in with a token: the bootstrap token
(`bazilion token show-local` on the server) or a device token. The daemon turns it into a session
cookie; the browser does not keep the token. A session ends after 30 days without use.

A phone or tablet can keep Bazilion on its home screen and be notified while it is closed
([phone and tablet](phone.md)).

Give each browser, phone or remote CLI its own device token, on **Setup → You and your devices**,
**Signed in**, or with the CLI. The plaintext is shown once; every token has full access
(with `BAZILION_BASH_SANDBOX=off` that includes running host commands through an Agent) and
expires only when you ask:

```sh
bazilion token create personal-laptop               # --expires-days 90 for one that expires
bazilion token list
bazilion session list
```

A remote CLI talks to the same HTTPS origin. Set `BAZILION_SERVER=https://bazilion.example.ts.net`
and `BAZILION_TOKEN=<device token>` in its environment, or save the pair with
`bazilion login --server https://bazilion.example.ts.net`, which asks for the token without
showing it (`bazilion logout` goes back to the local daemon). `login` stores the remote in the
local `auth.json`, so it needs a machine where Bazilion has started once; elsewhere use the two
environment variables. Keep the CLI at the release of the Bazilion it talks to: the HTTP API
changes between releases ([compatibility](compatibility.md)).

## Lost device

Revoke its token (`bazilion token revoke <id>`, or **Signed in** under **Setup → You and your
devices**); every browser session opened with it ends at once. A single session can be revoked with
`bazilion session revoke <id>`. The bootstrap token cannot be revoked, but it can be replaced:
**Replace** on its row there, or `bazilion token replace` on the server. The old one stops signing
in at once, every browser session opened with it ends (other than the one that asked), and the saved
secrets are encrypted again with the new one, which `bazilion token show-local` prints on the
server. A remote CLI that used the old one signs in again ([security](security.md)).
