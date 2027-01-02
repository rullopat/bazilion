import { basename } from 'node:path'
import { defineConfig } from 'vitest/config'
import { BaseSequencer, type TestSpecification } from 'vitest/node'

// About how many seconds each file takes on GitHub's Linux runner, its Bazilion's start included:
// what `--shard` shares the files out by. A figure that is off, or a file that is not here (it
// counts as the longest), makes a part longer than the others and leaves no file out.
const SECONDS: Record<string, number> = {
  'files.e2e.test.ts': 30,
  'markdown-editor.e2e.test.ts': 25,
  'performance-pages.e2e.test.ts': 115,
  'performance.e2e.test.ts': 105,
  'pictures.e2e.test.ts': 45,
  'templates.e2e.test.ts': 20,
  'web-accessibility.e2e.test.ts': 235,
  'web-agents.e2e.test.ts': 105,
  'web-conversation.e2e.test.ts': 65,
  'web-following.e2e.test.ts': 70,
  'web-long-conversation.e2e.test.ts': 100,
  'web-pages.e2e.test.ts': 125,
  'web-setup.e2e.test.ts': 130,
  'web-shell.e2e.test.ts': 60,
  'web-sign-in.e2e.test.ts': 35,
  'web-teams.e2e.test.ts': 95,
  'web-turns.e2e.test.ts': 90,
  'web-upgrades.e2e.test.ts': 65,
  'web-working.e2e.test.ts': 65,
}
const LONGEST = Math.max(...Object.values(SECONDS))

/** Shares the files out by the time they take: the longest first, each to the shortest part. */
class ByTime extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { shard } = this.ctx.config
    if (!shard) return files
    const seconds = (file: TestSpecification) => SECONDS[basename(file.moduleId)] ?? LONGEST
    const parts = Array.from({ length: shard.count }, () => ({
      seconds: 0,
      files: [] as TestSpecification[],
    }))
    // By name first, so that every part's machine shares them out the same way.
    const byName = [...files].sort((a, b) => (a.moduleId < b.moduleId ? -1 : 1))
    for (const file of byName.sort((a, b) => seconds(b) - seconds(a))) {
      const shortest = parts.reduce((least, part) => (part.seconds < least.seconds ? part : least))
      shortest.seconds += seconds(file)
      shortest.files.push(file)
    }
    return parts[shard.index - 1]?.files ?? []
  }
}

// The browser tests (e2e/): a built package, a real browser, one file at a time.
export default defineConfig({
  test: {
    include: ['e2e/**/*.e2e.test.ts'],
    fileParallelism: false,
    sequence: { sequencer: ByTime },
    hookTimeout: 180_000,
    testTimeout: 120_000,
  },
})
