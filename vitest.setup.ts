import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Tests must never touch the owner's real ~/.bazilion. Every test file gets a throwaway home
// unless it sets BAZILION_HOME itself; code that resolves the default home lands here instead.
// The homes live under the run's scratch root, which vitest.global-setup.ts removes.
if (!process.env.BAZILION_HOME) {
  const root = process.env.BAZILION_TEST_HOMES ?? tmpdir()
  process.env.BAZILION_HOME = mkdtempSync(join(root, 'home-'))
}

// A test that boots a daemon on a machine without a browser must not download Chromium.
process.env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD ??= '1'

// A daemon a test boots must not ask the npm registry which release is the latest (BAZ-113);
// the tests of that check point it at a registry of their own.
process.env.BAZILION_UPDATE_CHECK ??= 'false'
