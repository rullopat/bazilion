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

// Where commands run is what first run asks: a value exported in the shell that runs the tests
// would answer it for every daemon and every test of the question.
delete process.env.BAZILION_BASH_SANDBOX

// A daemon a test boots must not ask the npm registry which release is the latest (BAZ-113);
// the tests of that check point it at a registry of their own.
process.env.BAZILION_UPDATE_CHECK ??= 'false'

// Nor download the models memory search by meaning runs on (BAZ-142): notes are searched by
// keywords; the tests of the models set what they need.
process.env.BAZILION_MEMORY_SEARCH = 'keywords'
