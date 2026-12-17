import { vi } from 'vitest'

/** `folder` is the owner's home folder, until `vi.unstubAllEnvs()`. */
export function ownerHome(folder: string): void {
  vi.stubEnv('HOME', folder)
  // Windows reads the profile's.
  vi.stubEnv('USERPROFILE', folder)
}
