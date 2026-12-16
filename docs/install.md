# Installing Bazilion

## The one-line installer (macOS and Linux)

```sh
curl -fsSL https://bazilion.com/install.sh | bash
```

It needs nothing installed first, and asks for no password. On a Mac, open **Terminal** (type
"Terminal" in Spotlight), paste the line and press Return. The script is
[`scripts/install.sh`](../scripts/install.sh); the website serves a copy.

- **Node.js**: its own copy of Node.js 26.12.1, downloaded from nodejs.org and checked against
  its published checksums, in `~/.local/share/bazilion/node`. A Node installed some other way is
  left alone and not used.
- **Bazilion**: the npm package, installed by that Node into `~/.local/share/bazilion`, with a
  `bazilion` command in `~/.local/bin`. Shell settings are not changed: when `~/.local/bin` is
  not in your `PATH`, the script says so.
- **On macOS**, it then runs `bazilion app install` and `bazilion open` (below): Bazilion runs in
  the background, the Bazilion app is in Applications, and the browser opens signed in.
- **On Linux**, where systemd runs services for your user, it runs `bazilion service install`
  (below): Bazilion runs in the background, and the browser opens signed in, or on a computer
  without a desktop the sign-in link is printed. Elsewhere (most containers, a system without
  systemd) it says how to start Bazilion: `~/.local/bin/bazilion dashboard`.

Running the line again updates Bazilion to the latest release and restarts it; a running Bazilion
also says when a release is out and updates itself ([upgrading](upgrades.md)). Settings, all
optional: `BAZILION_VERSION` (a release instead of the latest), `BAZILION_PORT` and
`BAZILION_DAEMON_PORT` (22945 and 22946 otherwise), `BAZILION_NO_OPEN=1` (print the sign-in link
instead of opening it), and `BAZILION_PACKAGE` (a package file to install, for testing).

With Node.js 26.12.1 or a later 26.x already installed, `npm install -g bazilion` works as well;
`bazilion app install` then gives that install the app.

## Windows (beta)

In PowerShell (type "PowerShell" in the Start menu), paste:

```powershell
powershell -c "irm https://bazilion.com/install.ps1 | iex"
```

It needs nothing installed first, and asks for no administrator rights. The script is
[`scripts/install.ps1`](../scripts/install.ps1); the website serves a copy.

- **Node.js**: its own copy of Node.js 26.12.1, downloaded from nodejs.org and checked against
  its published checksums, in `%LOCALAPPDATA%\Bazilion\node`. Any other Node is left alone.
- **Bazilion**: the npm package, installed by that Node into `%LOCALAPPDATA%\Bazilion`, with a
  `bazilion` command in `%LOCALAPPDATA%\Bazilion\bin`, added to your own `PATH` (new terminal
  windows find it).
- **Bazilion in the Start menu**: it starts Bazilion in a window of its own and opens the web UI
  in your browser, signed in. The installer starts it once. Your data is in
  `%USERPROFILE%\.bazilion`.

Agents run their commands in Git for Windows' bash, which the installer does not bring: install
[Git for Windows](https://git-scm.com/download/win) first, or Agents cannot run commands. The
settings are those of the one-line installer, set in PowerShell before the line
(`$env:BAZILION_PORT = '8080'`), and `BAZILION_NO_START=1` installs without starting Bazilion.

What the beta does not do yet:

- **Run in the background.** Bazilion runs while its window is open, and closing the window stops
  it, with whatever its Agents were doing. It does not start by itself when you log in.
- **Update itself.** Setup → System says when a release is out: close Bazilion's window, run the
  line again, and start it from the Start menu.
- **Keep the sign-in link out of sight.** The browser is handed the link as the argument of a
  command, which other users of the computer could read in the two minutes it works. On a
  computer you share, sign in with the token instead (`bazilion token show-local`).
- **Interrupt a background job.** A command an Agent left running can be stopped, but not sent
  Ctrl-C.
- **Review changes.** The Changes view says that it does not review them on Windows yet.
- **Run commands in Docker.** Commands run on the computer, as you: the first run and Setup →
  Tools offer no Docker container there.

The beta is checked on GitHub's Windows runners, and outside the promise of
[compatibility](compatibility.md).

## The Bazilion app (macOS)

`bazilion app install` makes two things, both running this very install of Bazilion:

- **A background service**: a launchd agent in `~/Library/LaunchAgents/com.bazilion.dashboard.plist`
  that runs `bazilion dashboard --no-open` from login on, and again within seconds if it fails.
  macOS may say that `node` added an item that can run in the background; it is listed, and can
  be turned off, under **System Settings → General → Login Items**. What it prints goes to
  `~/Library/Logs/Bazilion/com.bazilion.dashboard.log`. The service sees the `PATH` of the
  terminal it was installed from, not the rest of that shell's variables: keep provider keys in
  Bazilion's own settings.
- **Bazilion.app**, in `/Applications` (or `~/Applications` when that cannot be written). Opening
  it runs `bazilion open`: it starts the service if it is not running, then opens the web UI in
  the default browser, signed in. If that fails, a dialog says why.

Run `bazilion app install` again after moving or upgrading the install it runs; it replaces the
app and restarts the service. `bazilion app status` says whether both are there and running;
`bazilion app remove` stops the service and removes the app, the service file and its log, and
keeps your data. A Bazilion already running on the same ports, such as `bazilion dashboard` in a
terminal, keeps them: the service starts at the next login, or when you run `bazilion open` once
that one has stopped. A home other than `~/.bazilion` (`BAZILION_HOME`) gets a service of its
own, named after it.

## The background service (Linux)

`bazilion service install` makes a systemd service of yours, `bazilion.service` in
`~/.config/systemd/user`, that runs `bazilion dashboard --no-open` of this very install from
login on, and again ten seconds after it fails. It needs no password. What it prints is in the
journal: `journalctl --user -u bazilion`. Like the Mac service it sees the `PATH` of the terminal
it was installed from, not the rest of that shell's variables.

Services of a user stop when their last session ends, as when you log out of a server reached
over SSH. `loginctl enable-linger` keeps yours running; `bazilion service install` says so when
it is not set.

Run `bazilion service install` again after moving the install; it restarts the service.
`bazilion service status` says whether it is there and running; `bazilion service remove` stops
and removes it, and keeps your data. `bazilion open` starts a stopped service, then opens the web
UI. A Bazilion already running on the same ports keeps them, as on a Mac. A home other than
`~/.bazilion` gets a service of its own, named after it.

## Ports

Bazilion listens on this computer only: the web UI on `127.0.0.1:22945`, and the daemon behind it
on `127.0.0.1:22946`, ports that developer tools do not take by themselves. `--port` and
`--daemon-port` choose others for `bazilion dashboard`, `bazilion app install` and
`bazilion service install` (for the installer, `BAZILION_PORT` and `BAZILION_DAEMON_PORT`). The app
and the service keep the ports chosen when they are installed again; on the defaults they name
none, and follow them. A service installed before 0.73.0, on 4322 and 4321, moves to the new ones
when it is installed again. The CLI finds the daemon of its home on whatever port it runs.

## Signing in

`bazilion dashboard` and `bazilion open` open the browser with a one-time sign-in link: the CLI
asks the daemon for it with the home's token, and the browser gets a session without the token
being pasted. A link works once, for two minutes; a used or expired one leads to the login page,
which says so. `bazilion open --print` prints the link instead of opening it. Another device, or
a browser without the link, signs in with a token, as before (`bazilion token show-local`, or a
device token from `bazilion token create`).

The link is not in the command line of any program, where another user of the computer could
read it and sign in first. On Linux the browser is started with a local address that leads to it
(`http://127.0.0.1:<a port>/`), so `bazilion open` ends once your browser has asked for it, and
says so when none did. A browser set with `BROWSER` is started the same way. That address
answers a program of yours only, once, and stops answering when `bazilion open` ends. Where the
daemon gives no link (a home without its `auth.json`), the web UI's own address is opened the
same way, and a browser has as long to ask for it as it has for a link, two minutes: on a
computer without a browser, or where none asked by then, `bazilion open` says that none opened
it, and that you sign in with the token.

## Removing Bazilion

```sh
~/.local/bin/bazilion app remove           # macOS: the app and the background service
~/.local/bin/bazilion service remove       # Linux: the background service
~/.local/bin/bazilion uninstall --all      # your data in ~/.bazilion, after asking
rm -rf ~/.local/share/bazilion ~/.local/bin/bazilion
```

On Windows, close Bazilion's window first, then in PowerShell:

```powershell
bazilion uninstall --all                   # your data in %USERPROFILE%\.bazilion, after asking
Remove-Item -Recurse "$env:LOCALAPPDATA\Bazilion"
Remove-Item "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Bazilion.lnk"
```

and remove `%LOCALAPPDATA%\Bazilion\bin` from your `PATH` (Settings, "Edit environment variables
for your account").

`bazilion uninstall` refuses while the Bazilion app's service, or the Linux service, is
installed, since the service would start Bazilion again. If you added Bazilion's extension to
Chrome, choose **Remove** for it at `chrome://extensions`: its folder goes with your data.
