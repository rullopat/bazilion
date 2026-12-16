// Opening an address in the default browser on Windows: Windows' own rundll32 hands it to the
// browser as it is. `cmd /c start` would split it at `&`, and a PATH could put another rundll32
// first.
import { join } from 'node:path'

/** The command and arguments that open `url` on Windows. */
export function windowsOpener(url: string): { command: string; args: string[] } {
  const rundll32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'rundll32.exe')
  return { command: rundll32, args: ['url.dll,FileProtocolHandler', url] }
}
