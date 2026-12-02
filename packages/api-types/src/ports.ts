// Where Bazilion listens on this computer unless told otherwise (`--port`, `--daemon-port`,
// `BAZILION_PORT`, `BAZILION_DAEMON_PORT`): the web UI, and the daemon behind it. Away from the ports developer tools
// take by themselves (Astro's 4321, Vite's 5173, 3000, 8080…) and below the range systems hand
// to outgoing connections (32768 and up on Linux), so that nothing else is likely to hold them.
// 22945 spells BAZIL on a phone's keypad.

export const DEFAULT_WEB_PORT = 22945
export const DEFAULT_DAEMON_PORT = 22946
