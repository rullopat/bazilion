// Names Windows cannot give a file or a folder: one of its devices (CON, NUL, COM1, …, with or
// without an extension), one holding a character it keeps for itself, or one ending in a dot or a
// space, which it drops (the name would then be another's). Refused on Windows alone: on Linux
// and macOS they are names like any other, and the ones a home already has keep working there.

const DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i
// biome-ignore lint/suspicious/noControlCharactersInRegex: Windows refuses names holding them.
const KEPT = /[<>:"|?*\u0000-\u001f]/

/** Why Windows cannot hold `name` as a file or folder name; null when it can, or off Windows. */
export function windowsNameProblem(
  name: string,
  windows = process.platform === 'win32',
): string | null {
  if (!windows) return null
  if (DEVICE.test(name)) return `Windows keeps the name ${name.split('.')[0]} for a device`
  if (KEPT.test(name)) return 'Windows keeps the characters < > : " | ? * for itself'
  if (/[. ]$/.test(name)) return 'Windows drops a dot or a space at the end of a name'
  return null
}
