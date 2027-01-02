import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { type BazilionDb, openDb, openInMemoryDb } from '../../src/core/db/client.ts'
import {
  DatabaseUpgradeError,
  IncompatibleDatabaseError,
  initSchema,
  loadMigrations,
  type Migration,
  NewerDatabaseError,
  readHomeSchema,
  type SchemaObject,
  type SchemaPlan,
  shippedSchema,
} from '../../src/core/db/schema.ts'
import { openConfig } from '../../src/core/repos/config.ts'
import * as results from '../../src/core/repos/results.ts'
import { openSecrets } from '../../src/core/repos/secrets.ts'
import { expectMode } from '../expect-mode.ts'

const shipped = shippedSchema()
const baseline = shipped.migrations[0] as Migration

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'bazilion-migrations-'))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

const read = (db: BazilionDb) => (query: string) =>
  db.raw.query<SchemaObject, []>(query).all() as SchemaObject[]
const userVersion = (db: BazilionDb) =>
  db.raw.query<{ user_version: number }, []>('PRAGMA user_version').get()?.user_version
const columns = (db: BazilionDb, table: string) =>
  db.raw
    .query<{ name: string }, [string]>('SELECT name FROM pragma_table_info(?)')
    .all(table)
    .map((row) => row.name)

function replaceOnce(text: string, from: string, to: string): string {
  expect(text.split(from)).toHaveLength(2)
  return text.replace(from, to)
}

// A release after the baseline, written the way a real one would be: a column added to `config`,
// and `agent_triggers` rebuilt to take a new kind and a column, which SQLite can only do by
// copying the table. Its whole schema is the baseline with the same changes made by hand.
const TRIGGERS_V1 =
  "kind TEXT NOT NULL CHECK (kind IN ('interval','cron')),\n  interval_sec INTEGER,\n  cron_expr TEXT,"
const TRIGGERS_V2 =
  "kind TEXT NOT NULL CHECK (kind IN ('interval','cron','once')),\n  interval_sec INTEGER,\n  cron_expr TEXT,\n  run_at INTEGER,"
const CONFIG_V1 =
  'CREATE TABLE config (\n  key TEXT PRIMARY KEY,\n  value TEXT NOT NULL,\n  updated_at INTEGER NOT NULL\n);'
const CONFIG_V2 =
  'CREATE TABLE config (\n  key TEXT PRIMARY KEY,\n  value TEXT NOT NULL,\n  updated_at INTEGER NOT NULL,\n  note TEXT\n);'
const schemaV2 = replaceOnce(
  replaceOnce(baseline.sql, TRIGGERS_V1, TRIGGERS_V2),
  CONFIG_V1,
  CONFIG_V2,
)
const migrationV2 = `
ALTER TABLE config ADD COLUMN note TEXT;
CREATE TABLE agent_triggers_new (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  ${TRIGGERS_V2}
  message TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_fired_at INTEGER,
  created_at INTEGER NOT NULL
);
INSERT INTO agent_triggers_new
  (id, agent_id, kind, interval_sec, cron_expr, message, enabled, last_fired_at, created_at)
  SELECT id, agent_id, kind, interval_sec, cron_expr, message, enabled, last_fired_at, created_at
  FROM agent_triggers;
DROP TABLE agent_triggers;
ALTER TABLE agent_triggers_new RENAME TO agent_triggers;
CREATE INDEX agent_triggers_agent ON agent_triggers(agent_id);
CREATE INDEX agent_triggers_enabled ON agent_triggers(enabled) WHERE enabled = 1;
`

function planWith(sql: string, schemaSql = schemaV2): SchemaPlan {
  return { schemaSql, migrations: [baseline, { version: 2, name: '002-test.sql', sql }] }
}

/** A home as 0.26.0 to 0.62.0 left it: the baseline, no schema version, and some rows. */
function writeUnversionedHome(path: string): void {
  const db = openDb(path)
  try {
    db.raw.exec(baseline.sql)
    db.raw.exec(`
      INSERT INTO teams (id, name, created_at) VALUES ('team', 'Team', 1);
      INSERT INTO profiles (id, name, default_model, created_at, updated_at)
        VALUES ('profile', 'Profile', 'lmstudio:test', 1, 1);
      INSERT INTO agents (id, profile_id, name, status, team_id, created_at)
        VALUES ('agent', 'profile', 'Agent', 'idle', 'team', 1);
      INSERT INTO agent_conversations (id, agent_id, title, created_at, updated_at)
        VALUES ('conversation', 'agent', 'Kept', 1, 1);
      INSERT INTO agent_triggers (id, agent_id, kind, cron_expr, message, created_at)
        VALUES ('trigger', 'agent', 'cron', '0 9 * * *', 'Morning summary', 1);
      INSERT INTO trigger_dispatches (id, trigger_id, agent_id, conversation_id, scheduled_at, status)
        VALUES ('dispatch', 'trigger', 'agent', 'conversation', 2, 'succeeded');
      INSERT INTO config (key, value, updated_at) VALUES ('kept', 'yes', 1);
    `)
  } finally {
    db.close()
  }
}

test('the migrations, applied in order to an empty database, give exactly schema.sql', () => {
  const db = openInMemoryDb('')
  try {
    for (const migration of shipped.migrations) db.raw.exec(migration.sql)
    expect(readHomeSchema(read(db), shipped.migrations.length)).toEqual({
      kind: 'known',
      version: shipped.migrations.length,
      stamped: true,
    })
  } finally {
    db.close()
  }
})

test('a fresh home gets the whole schema and the latest version', () => {
  const db = openDb(join(home, 'bazilion.db'))
  try {
    expect(initSchema(db)).toEqual({ kind: 'created', version: shipped.migrations.length })
    expect(userVersion(db)).toBe(shipped.migrations.length)
    expect(initSchema(db)).toEqual({ kind: 'current', version: shipped.migrations.length })
  } finally {
    db.close()
  }
})

test('a home from before schema versions is version 1, and this release stamps it', () => {
  const path = join(home, 'bazilion.db')
  writeUnversionedHome(path)
  const db = openDb(path)
  try {
    expect(userVersion(db)).toBe(0)
    const outcome = initSchema(db, { copyDir: join(home, 'upgrades') })
    expect(outcome.kind).toBe(shipped.migrations.length === 1 ? 'current' : 'upgraded')
    expect(userVersion(db)).toBe(shipped.migrations.length)
    expect(
      db.raw.query<{ value: string }, []>("SELECT value FROM config WHERE key = 'kept'").get(),
    ).toEqual({ value: 'yes' })
  } finally {
    db.close()
  }
})

test("the shipped migrations keep a home's schedules and their runs, set by the owner", () => {
  const path = join(home, 'bazilion.db')
  writeUnversionedHome(path)
  const db = openDb(path)
  try {
    initSchema(db, { copyDir: join(home, 'upgrades') })
    expect(
      db.raw
        .query<Record<string, unknown>, []>(
          'SELECT id, kind, cron_expr, run_at, message, conversation_id, set_by, notify FROM agent_triggers',
        )
        .all(),
    ).toEqual([
      {
        id: 'trigger',
        kind: 'cron',
        cron_expr: '0 9 * * *',
        run_at: null,
        message: 'Morning summary',
        conversation_id: null,
        set_by: 'owner',
        // Every schedule there is tells the owner's devices when it ends, from 0.72.0.
        notify: 1,
      },
    ])
    expect(db.raw.query<{ id: string }, []>('SELECT id FROM trigger_dispatches').all()).toEqual([
      { id: 'dispatch' },
    ])
  } finally {
    db.close()
  }
})

test("the shipped migrations keep the list's order: the Default Team first, then by creation", () => {
  const path = join(home, 'bazilion.db')
  writeUnversionedHome(path)
  const seed = openDb(path)
  seed.raw.exec(`
    INSERT INTO teams (id, name, created_at) VALUES ('default', 'Default', 5);
    INSERT INTO teams (id, name, created_at) VALUES ('ops', 'Ops', 3);
    INSERT INTO agents (id, profile_id, name, status, team_id, created_at)
      VALUES ('second', 'profile', 'Second', 'idle', 'team', 7);
    INSERT INTO agents (id, profile_id, name, status, team_id, created_at)
      VALUES ('first', 'profile', 'First', 'idle', 'team', 0);
    INSERT INTO agents (id, profile_id, name, status, team_id, created_at)
      VALUES ('elsewhere', 'profile', 'Elsewhere', 'idle', 'ops', 9);
  `)
  seed.close()
  const db = openDb(path)
  try {
    initSchema(db, { copyDir: join(home, 'upgrades') })
    expect(
      db.raw
        .query<{ id: string; position: number }, []>(
          'SELECT id, position FROM teams ORDER BY position',
        )
        .all(),
    ).toEqual([
      { id: 'default', position: 0 },
      { id: 'team', position: 1 },
      { id: 'ops', position: 2 },
    ])
    expect(
      db.raw
        .query<{ id: string; position: number }, []>(
          'SELECT id, position FROM agents ORDER BY team_id, position',
        )
        .all(),
    ).toEqual([
      { id: 'elsewhere', position: 0 },
      { id: 'first', position: 0 },
      { id: 'agent', position: 1 },
      { id: 'second', position: 2 },
    ])
  } finally {
    db.close()
  }
})

test("About you starts from the Default Team's USER.md, and every Team keeps its text", () => {
  const path = join(home, 'bazilion.db')
  writeUnversionedHome(path)
  const seed = openDb(path)
  seed.raw.exec(`
    INSERT INTO teams (id, name, user_md, created_at) VALUES ('default', 'Default', 'I am Lena.', 5);
    UPDATE teams SET user_md = 'Here I am the editor.' WHERE id = 'team';
  `)
  seed.close()
  const db = openDb(path)
  try {
    initSchema(db, { copyDir: join(home, 'upgrades') })
    expect(db.raw.query<{ text: string }, []>('SELECT text FROM about_you').all()).toEqual([
      { text: 'I am Lena.' },
    ])
    expect(
      db.raw
        .query<{ id: string; user_md: string; reads_about_you: number }, []>(
          'SELECT id, user_md, reads_about_you FROM teams ORDER BY id',
        )
        .all(),
    ).toEqual([
      // Its Agents read the same text as before, now as About you.
      { id: 'default', user_md: '', reads_about_you: 1 },
      { id: 'team', user_md: 'Here I am the editor.', reads_about_you: 1 },
    ])
  } finally {
    db.close()
  }
})

test('an upgrade keeps the imported skills as they were recorded, with no author', () => {
  const path = join(home, 'bazilion.db')
  writeUnversionedHome(path)
  const seed = openDb(path)
  seed.raw.exec("INSERT INTO skill_meta (name, source, imported_at) VALUES ('notes', 'folder', 7)")
  seed.close()
  const db = openDb(path)
  try {
    initSchema(db, { copyDir: join(home, 'upgrades') })
    expect(db.raw.query('SELECT * FROM skill_meta').all()).toEqual([
      {
        name: 'notes',
        source: 'folder',
        imported_at: 7,
        written_by: null,
        written_by_name: null,
        written_at: null,
        changed_at: null,
      },
    ])
  } finally {
    db.close()
  }
})

test('the Team templates there are go on making Teams that read About you', () => {
  const path = join(home, 'bazilion.db')
  writeUnversionedHome(path)
  const seed = openDb(path)
  seed.raw.exec(`
    INSERT INTO team_templates (id, name, user_md, policy_mode, created_at, updated_at)
      VALUES ('review', 'Review', '# Review', 'restricted', 1, 2);
  `)
  seed.close()
  const db = openDb(path)
  try {
    initSchema(db, { copyDir: join(home, 'upgrades') })
    expect(db.raw.query('SELECT * FROM team_templates').all()).toEqual([
      {
        id: 'review',
        name: 'Review',
        user_md: '# Review',
        policy_mode: 'restricted',
        created_at: 1,
        updated_at: 2,
        reads_about_you: 1,
      },
    ])
  } finally {
    db.close()
  }
})

test('the connections there are go on allowing any message, in Teams and in templates', () => {
  const path = join(home, 'bazilion.db')
  writeUnversionedHome(path)
  const seed = openDb(path)
  seed.raw.exec(`
    INSERT INTO agents (id, profile_id, name, status, team_id, created_at)
      VALUES ('other', 'profile', 'Other', 'idle', 'team', 2);
    INSERT INTO teams (id, name, created_at) VALUES ('closing', 'Closing', 2);
    INSERT INTO team_policy_edges (team_id, source, target) VALUES
      ('team', 'agent', 'other'), ('team', 'other', 'agent'), ('team', 'outside', 'agent'),
      ('closing', 'left', 'outside');
    INSERT INTO team_templates (id, name, user_md, policy_mode, created_at, updated_at)
      VALUES ('review', 'Review', NULL, 'restricted', 1, 2);
    INSERT INTO team_template_slots (template_id, position, profile_id, agent_name)
      VALUES ('review', 0, 'profile', 'author'), ('review', 1, 'profile', 'reviewer');
    INSERT INTO team_template_edges (template_id, source, target) VALUES
      ('review', '0', '1'), ('review', '1', 'outside');
    INSERT INTO messages (id, from_agent_id, to_agent_id, reply_to, causal_chain_id, payload, created_at)
      VALUES ('asked', 'agent', 'other', NULL, 'asked', 'A question', 3),
             ('answer', 'other', 'agent', 'asked', 'asked', 'Its answer', 4);
  `)
  seed.close()
  const db = openDb(path)
  try {
    initSchema(db, { copyDir: join(home, 'upgrades') })
    expect(db.raw.query('SELECT * FROM team_policy_edges ORDER BY source, target').all()).toEqual([
      { team_id: 'team', source: 'agent', target: 'other', answers_only_since: null },
      { team_id: 'closing', source: 'left', target: 'outside', answers_only_since: null },
      { team_id: 'team', source: 'other', target: 'agent', answers_only_since: null },
      { team_id: 'team', source: 'outside', target: 'agent', answers_only_since: null },
    ])
    expect(db.raw.query('SELECT * FROM team_template_edges ORDER BY source, target').all()).toEqual(
      [
        { template_id: 'review', source: '0', target: '1', answers_only: 0 },
        { template_id: 'review', source: '1', target: 'outside', answers_only: 0 },
      ],
    )
    // The tables were made anew: what they refuse, and what goes with a Team or a template, stays.
    expect(() =>
      db.raw.run(
        "INSERT INTO team_policy_edges (team_id, source, target) VALUES ('team', 'agent', 'agent')",
      ),
    ).toThrow()
    expect(() =>
      db.raw.run(
        "INSERT INTO team_policy_edges (team_id, source, target) VALUES ('team', 'agent', 'other')",
      ),
    ).toThrow()
    expect(() =>
      db.raw.run(
        "INSERT INTO team_template_edges (template_id, source, target, answers_only) VALUES ('review', '0', 'outside', 2)",
      ),
    ).toThrow()
    db.raw.run("DELETE FROM team_templates WHERE id = 'review'")
    expect(db.raw.query('SELECT * FROM team_template_edges').all()).toEqual([])
    // A Team's edges go with it.
    db.raw.run("DELETE FROM teams WHERE id = 'closing'")
    expect(db.raw.query("SELECT * FROM team_policy_edges WHERE team_id = 'closing'").all()).toEqual(
      [],
    )
    // The answers there are are found by the message they answer.
    expect(
      db.raw
        .query<{ detail: string }, []>(
          "EXPLAIN QUERY PLAN SELECT 1 FROM messages WHERE reply_to = 'asked' AND from_agent_id = 'other' AND to_agent_id = 'agent'",
        )
        .all()
        .map((row) => row.detail)
        .join(' '),
    ).toContain('messages_answers')
  } finally {
    db.close()
  }
})

test("a saved result's bytes leave the database for a file of the home, and nothing else of it changes", () => {
  const path = join(home, 'bazilion.db')
  writeUnversionedHome(path)
  const bytes = Buffer.from('the report as it was saved')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const seed = openDb(path)
  seed.raw.run(
    `INSERT INTO agent_results (id, team_id, agent_id, session_id, tool_call_id, source_index,
      name, mime_type, byte_length, sha256, image_model, created_at, bytes)
     VALUES ('00000000-0000-4000-8000-000000000001', 'team', 'agent', 'conversation', 'call', 0,
      'report.txt', 'text/plain', ?, ?, NULL, 5, ?)`,
    [bytes.byteLength, sha256, bytes],
  )
  seed.close()
  const db = openDb(path)
  try {
    initSchema(db, { copyDir: join(home, 'upgrades') })
    expect(columns(db, 'agent_results')).not.toContain('bytes')
    expect(db.raw.query('SELECT * FROM agent_results').all()).toEqual([
      {
        id: '00000000-0000-4000-8000-000000000001',
        team_id: 'team',
        agent_id: 'agent',
        session_id: 'conversation',
        tool_call_id: 'call',
        source_index: 0,
        name: 'report.txt',
        mime_type: 'text/plain',
        byte_length: bytes.byteLength,
        sha256,
        image_model: null,
        created_at: 5,
      },
    ])
    // A file of any size is saved now: the old ceiling of 25 MiB is gone from the table.
    db.raw.run('UPDATE agent_results SET byte_length = ?', [4 * 1024 ** 3])
    db.raw.run('UPDATE agent_results SET byte_length = ?', [bytes.byteLength])
    // The migration keeps the bytes in the database; the daemon's start writes them out.
    expect(results.moveSavedBytesOut(db)).toBe(1)
    expect(results.read(db, '00000000-0000-4000-8000-000000000001')).toEqual(bytes)
    expect(db.raw.query('SELECT * FROM agent_result_bytes').all()).toEqual([])
  } finally {
    db.close()
  }
  // Nor do the pages they were on keep them, for a backup of the database to carry.
  expect(readFileSync(path).includes(bytes)).toBe(false)
})

test('messages between Agents keep their rows and take the state they were in', () => {
  const path = join(home, 'bazilion.db')
  const seed = openDb(path)
  // A home as 0.98 left it: schema 18.
  for (const migration of shipped.migrations.slice(0, 18)) seed.raw.exec(migration.sql)
  seed.raw.exec(`
    PRAGMA user_version = 18;
    INSERT INTO teams (id, name, created_at) VALUES ('team', 'Team', 1);
    INSERT INTO profiles (id, name, default_model, created_at, updated_at)
      VALUES ('profile', 'Profile', 'lmstudio:test', 1, 1);
    INSERT INTO agents (id, profile_id, name, status, team_id, created_at) VALUES
      ('a', 'profile', 'A', 'idle', 'team', 1), ('b', 'profile', 'B', 'idle', 'team', 1);
    INSERT INTO agent_conversations (id, agent_id, title, created_at, updated_at)
      VALUES ('conversation', 'a', 'Kept', 1, 1);
    INSERT INTO messages (id, from_agent_id, to_agent_id, reply_to, causal_chain_id, causal_hop,
      payload, created_at, read_at, conversation_id) VALUES
      ('unread', 'a', 'b', NULL, 'unread', 0, '{"text":"later"}', 10, NULL, 'conversation'),
      ('asked', 'a', 'b', NULL, 'asked', 0, '{"text":"when?"}', 20, 21, 'conversation'),
      ('answer', 'b', 'a', 'asked', 'asked', 1, '{"text":"Monday"}', 22, 23, NULL),
      ('read', 'a', 'b', NULL, 'read', 0, '{"text":"fyi"}', 30, 31, NULL),
      ('cut', 'a', 'b', NULL, 'cut', 0, '{"text":"loop"}', 40, 41, NULL);
    INSERT INTO agent_loop_break_events (id, causal_chain_id, parent_message_id, from_agent_id,
      to_agent_id, source_team_id, target_team_id, attempted_hop, max_hops, reason, origin,
      created_at)
      VALUES ('stop', 'cut', 'cut', 'a', 'b', 'team', 'team', 0, 0, 'stopped', 'operator', 42);
  `)
  seed.close()
  const db = openDb(path)
  try {
    initSchema(db, { copyDir: join(home, 'upgrades') })
    expect(
      db.raw
        .query('SELECT id, state, state_at, read_at, taken_by FROM messages ORDER BY created_at')
        .all(),
    ).toEqual([
      { id: 'unread', state: 'waiting', state_at: 10, read_at: null, taken_by: null },
      { id: 'asked', state: 'answered', state_at: 21, read_at: 21, taken_by: null },
      { id: 'answer', state: 'ended', state_at: 23, read_at: 23, taken_by: null },
      { id: 'read', state: 'ended', state_at: 31, read_at: 31, taken_by: null },
      { id: 'cut', state: 'stopped', state_at: 41, read_at: 41, taken_by: null },
    ])
    // Every conversation there was is one with the owner.
    expect(
      db.raw.query('SELECT id, from_agent_id, exchange_id FROM agent_conversations').all(),
    ).toEqual([{ id: 'conversation', from_agent_id: null, exchange_id: null }])
  } finally {
    db.close()
  }
})

test('what runs on multi-gufo goes on at its default reasoning, and the rest keeps its level', () => {
  const path = join(home, 'bazilion.db')
  const seed = openDb(path)
  // A home as 0.99.5 left it: schema 20.
  for (const migration of shipped.migrations.slice(0, 20)) seed.raw.exec(migration.sql)
  seed.raw.exec(`
    PRAGMA user_version = 20;
    INSERT INTO teams (id, name, created_at) VALUES ('team', 'Team', 1);
    INSERT INTO profiles (id, name, default_model, reasoning_level, created_at, updated_at) VALUES
      ('gufo', 'Gufo', 'multi-gufo:chat', 'high', 1, 1),
      ('hosted', 'Hosted', 'openai:gpt', 'low', 1, 1);
    INSERT INTO agents (id, profile_id, name, model_override, status, reasoning_level, team_id, created_at) VALUES
      ('a', 'gufo', 'A', NULL, 'idle', 'medium', 'team', 1),
      ('b', 'gufo', 'B', 'openai:gpt', 'idle', 'high', 'team', 1),
      ('c', 'hosted', 'C', NULL, 'idle', 'low', 'team', 1),
      ('d', 'hosted', 'D', 'multi-gufo:qwen', 'archived', 'xhigh', 'team', 1);
    INSERT INTO team_templates (id, name, created_at, updated_at) VALUES ('t', 'T', 1, 1);
    INSERT INTO team_template_slots
      (template_id, position, profile_id, agent_name, model_override, reasoning_level, layout_x) VALUES
      ('t', 0, 'gufo', 'follows', NULL, NULL, 1.5),
      ('t', 1, 'gufo', 'own level', NULL, 'high', NULL),
      ('t', 2, 'gufo', 'hosted', 'openai:gpt', NULL, NULL),
      ('t', 3, 'hosted', 'on gufo', 'multi-gufo:chat', NULL, NULL),
      ('t', 4, 'hosted', 'untouched', NULL, NULL, NULL);
  `)
  seed.close()
  const db = openDb(path)
  try {
    initSchema(db, { copyDir: join(home, 'upgrades') })
    const levels = (query: string) =>
      db.raw
        .query<{ id: string; level: string | null }, []>(query)
        .all()
        .map((row) => [row.id, row.level])
    expect(levels('SELECT id, reasoning_level AS level FROM agents ORDER BY id')).toEqual([
      ['a', 'default'],
      ['b', 'high'],
      ['c', 'low'],
      ['d', 'default'],
    ])
    expect(levels('SELECT id, reasoning_level AS level FROM profiles ORDER BY id')).toEqual([
      ['gufo', 'default'],
      ['hosted', 'low'],
    ])
    expect(
      levels(
        'SELECT agent_name AS id, reasoning_level AS level FROM team_template_slots ORDER BY position',
      ),
    ).toEqual([
      ['follows', null],
      ['own level', 'default'],
      ['hosted', 'high'],
      ['on gufo', 'default'],
      ['untouched', null],
    ])
    expect(
      db.raw.query('SELECT layout_x FROM team_template_slots WHERE position = 0').get(),
    ).toEqual({ layout_x: 1.5 })
  } finally {
    db.close()
  }
})

test('the models templates and Agents chose stay, and five more abilities can have one', () => {
  const path = join(home, 'bazilion.db')
  const seed = openDb(path)
  // A home as 0.106.1 left it: schema 23.
  for (const migration of shipped.migrations.slice(0, 23)) seed.raw.exec(migration.sql)
  seed.raw.exec(`
    PRAGMA user_version = 23;
    INSERT INTO teams (id, name, created_at) VALUES ('team', 'Team', 1);
    INSERT INTO profiles (id, name, default_model, created_at, updated_at)
      VALUES ('writer', 'Writer', 'lmstudio:test', 1, 1);
    INSERT INTO agents (id, profile_id, name, status, team_id, created_at)
      VALUES ('ada', 'writer', 'Ada', 'idle', 'team', 1);
    INSERT INTO profile_ability_models (profile_id, ability, model, fallback_model) VALUES
      ('writer', 'images', 'openai:gpt-image-2', 'llama-swap:image'),
      ('writer', 'speech', 'off', NULL);
    INSERT INTO agent_ability_models (agent_id, ability, model, fallback_model) VALUES
      ('ada', 'transcription', 'llama-swap:transcribe', NULL),
      ('ada', 'video', NULL, 'xai:grok-imagine-video-1.5');
  `)
  // What 0.106.1 refused, so that the test says what the migration changes.
  expect(() =>
    seed.raw.exec(
      "INSERT INTO agent_ability_models (agent_id, ability, model) VALUES ('ada', 'svg', 'off')",
    ),
  ).toThrow(/CHECK constraint failed/)
  seed.close()
  const db = openDb(path)
  try {
    initSchema(db, { copyDir: join(home, 'upgrades') })
    const chosen = (table: string, owner: string) =>
      db.raw
        .query<
          { owner: string; ability: string; model: string | null; fallback: string | null },
          []
        >(
          `SELECT ${owner} AS owner, ability, model, fallback_model AS fallback FROM ${table} ORDER BY ability`,
        )
        .all()
        .map((row) => [row.owner, row.ability, row.model, row.fallback])
    expect(chosen('profile_ability_models', 'profile_id')).toEqual([
      ['writer', 'images', 'openai:gpt-image-2', 'llama-swap:image'],
      ['writer', 'speech', 'off', null],
    ])
    expect(chosen('agent_ability_models', 'agent_id')).toEqual([
      ['ada', 'transcription', 'llama-swap:transcribe', null],
      ['ada', 'video', null, 'xai:grok-imagine-video-1.5'],
    ])
    for (const ability of ['voice-design', 'voice-cloning', 'svg', 'decisions', 'moderation']) {
      db.raw
        .query('INSERT INTO profile_ability_models (profile_id, ability, model) VALUES (?, ?, ?)')
        .run('writer', ability, 'llama-swap:a-model')
      db.raw
        .query('INSERT INTO agent_ability_models (agent_id, ability, model) VALUES (?, ?, ?)')
        .run('ada', ability, 'llama-swap:a-model')
    }
    // Still only the abilities there are, and a choice goes with whoever made it.
    expect(() =>
      db.raw.exec(
        "INSERT INTO agent_ability_models (agent_id, ability, model) VALUES ('ada', 'dance', 'off')",
      ),
    ).toThrow(/CHECK constraint failed/)
    db.raw.exec("DELETE FROM agents WHERE id = 'ada'")
    expect(chosen('agent_ability_models', 'agent_id')).toEqual([])
  } finally {
    db.close()
  }
})

test('what a home holds under multi-gufo moves to llama-swap, and the rest stays', () => {
  const path = join(home, 'bazilion.db')
  const seed = openDb(path)
  // A home as 0.102.0 left it: schema 21.
  for (const migration of shipped.migrations.slice(0, 21)) seed.raw.exec(migration.sql)
  seed.raw.exec(`
    PRAGMA user_version = 21;
    INSERT INTO teams (id, name, created_at) VALUES ('team', 'Team', 1);
    INSERT INTO profiles (id, name, default_model, fallback_model, created_at, updated_at) VALUES
      ('local', 'Local', 'multi-gufo:chat', 'openai:gpt', 1, 1),
      ('hosted', 'Hosted', 'openai:gpt', 'multi-gufo:small-one', 1, 1),
      ('other', 'Other', 'lmstudio:multi-gufo:odd', 'off', 1, 1);
    INSERT INTO agents (id, profile_id, name, model_override, fallback_model, status, team_id, created_at) VALUES
      ('a', 'local', 'A', NULL, NULL, 'idle', 'team', 1),
      ('b', 'hosted', 'B', 'multi-gufo:big-one', 'multi-gufo:chat', 'idle', 'team', 1),
      ('c', 'hosted', 'C', 'openai:gpt', 'off', 'archived', 'team', 1);
    INSERT INTO team_templates (id, name, created_at, updated_at) VALUES ('t', 'T', 1, 1);
    INSERT INTO team_template_slots (template_id, position, profile_id, agent_name, model_override) VALUES
      ('t', 0, 'hosted', 'moved', 'multi-gufo:chat'),
      ('t', 1, 'hosted', 'kept', 'openai:gpt'),
      ('t', 2, 'local', 'follows', NULL);
    INSERT INTO profile_ability_models (profile_id, ability, model, fallback_model) VALUES
      ('local', 'images', 'multi-gufo:image', 'openai:gpt-image'),
      ('hosted', 'speech', 'off', 'multi-gufo:voice');
    INSERT INTO agent_ability_models (agent_id, ability, model, fallback_model) VALUES
      ('a', 'video', 'multi-gufo:video', NULL),
      ('b', 'transcription', 'openai:whisper', 'multi-gufo:asr');
    INSERT INTO provider_state (provider_id, enabled, updated_at) VALUES
      ('multi-gufo', 1, 5), ('openai', 1, 6);
    INSERT INTO provider_models (provider, model, added_at) VALUES
      ('multi-gufo', 'chat', 1), ('multi-gufo', 'big-one', 2), ('openai', 'gpt', 3);
    INSERT INTO config (key, value, updated_at) VALUES
      ('MULTI_GUFO_URL', 'http://127.0.0.1:9000/v1', 1),
      ('BAZILION_IMAGE_MODEL', 'multi-gufo:image', 1),
      ('BAZILION_IMAGE_FALLBACK_MODEL', 'openai:gpt-image', 1),
      ('BAZILION_FALLBACK_MODEL', 'multi-gufo:small-one', 1),
      ('BAZILION_MEMORY_EMBEDDINGS', 'multi-gufo:embed', 1),
      ('BAZILION_MEMORY_RERANKER_FALLBACK', 'multi-gufo:rerank', 1),
      ('BAZILION_COMMAND_REVIEW_MODEL', 'openai:gpt', 1),
      ('MODEL_CONTEXT_WINDOWS', '{"multi-gufo:chat":32768,"lmstudio:test":8192}', 1),
      ('PROVIDER_CHECKS', '{"multi-gufo":{"ok":true,"at":7,"model":"chat"},"openai":{"ok":true,"at":8,"model":"gpt"}}', 1),
      ('SEARXNG_URL', 'http://127.0.0.1:8888', 1);
    INSERT INTO agent_results
      (id, team_id, agent_id, session_id, tool_call_id, name, mime_type, byte_length, sha256, image_model, created_at) VALUES
      ('r1', 'team', 'a', 's', 'call-1', 'boat.png', 'image/png', 3, '${'a'.repeat(64)}', 'multi-gufo:image', 1),
      ('r2', 'team', 'a', 's', 'call-2', 'kite.png', 'image/png', 3, '${'b'.repeat(64)}', 'openai:gpt-image', 1),
      ('r3', 'team', 'a', 's', 'call-3', 'notes.md', 'text/markdown', 3, '${'c'.repeat(64)}', NULL, 1);
  `)
  openSecrets(seed, 'the bootstrap token').set('MULTI_GUFO_API_KEY', 'the-key')
  openSecrets(seed, 'the bootstrap token').set('OPENAI_API_KEY', 'sk-other')
  seed.close()
  const db = openDb(path)
  try {
    expect(initSchema(db, { copyDir: join(home, 'upgrades') })).toMatchObject({
      kind: 'upgraded',
      from: 21,
    })
    const rows = (query: string) => db.raw.query<Record<string, unknown>, []>(query).all()
    expect(rows('SELECT id, default_model, fallback_model FROM profiles ORDER BY id')).toEqual([
      { id: 'hosted', default_model: 'openai:gpt', fallback_model: 'llama-swap:small-one' },
      { id: 'local', default_model: 'llama-swap:chat', fallback_model: 'openai:gpt' },
      // Another provider's model, whatever it is called: as it was.
      { id: 'other', default_model: 'lmstudio:multi-gufo:odd', fallback_model: 'off' },
    ])
    expect(rows('SELECT id, model_override, fallback_model FROM agents ORDER BY id')).toEqual([
      { id: 'a', model_override: null, fallback_model: null },
      { id: 'b', model_override: 'llama-swap:big-one', fallback_model: 'llama-swap:chat' },
      { id: 'c', model_override: 'openai:gpt', fallback_model: 'off' },
    ])
    expect(
      rows('SELECT agent_name, model_override FROM team_template_slots ORDER BY position'),
    ).toEqual([
      { agent_name: 'moved', model_override: 'llama-swap:chat' },
      { agent_name: 'kept', model_override: 'openai:gpt' },
      { agent_name: 'follows', model_override: null },
    ])
    expect(
      rows(
        'SELECT profile_id, model, fallback_model FROM profile_ability_models ORDER BY profile_id',
      ),
    ).toEqual([
      { profile_id: 'hosted', model: 'off', fallback_model: 'llama-swap:voice' },
      { profile_id: 'local', model: 'llama-swap:image', fallback_model: 'openai:gpt-image' },
    ])
    expect(
      rows('SELECT agent_id, model, fallback_model FROM agent_ability_models ORDER BY agent_id'),
    ).toEqual([
      { agent_id: 'a', model: 'llama-swap:video', fallback_model: null },
      { agent_id: 'b', model: 'openai:whisper', fallback_model: 'llama-swap:asr' },
    ])
    expect(rows('SELECT provider_id, enabled, updated_at FROM provider_state ORDER BY 1')).toEqual([
      { provider_id: 'llama-swap', enabled: 1, updated_at: 5 },
      { provider_id: 'openai', enabled: 1, updated_at: 6 },
    ])
    expect(rows('SELECT provider, model, added_at FROM provider_models ORDER BY added_at')).toEqual(
      [
        { provider: 'llama-swap', model: 'chat', added_at: 1 },
        { provider: 'llama-swap', model: 'big-one', added_at: 2 },
        { provider: 'openai', model: 'gpt', added_at: 3 },
      ],
    )
    expect(rows('SELECT id, image_model FROM agent_results ORDER BY id')).toEqual([
      { id: 'r1', image_model: 'llama-swap:image' },
      { id: 'r2', image_model: 'openai:gpt-image' },
      { id: 'r3', image_model: null },
    ])
    expect(
      Object.fromEntries(
        openConfig(db)
          .list()
          .map((row) => [row.key, row.value]),
      ),
    ).toEqual({
      LLAMA_SWAP_URL: 'http://127.0.0.1:9000/v1',
      BAZILION_IMAGE_MODEL: 'llama-swap:image',
      BAZILION_IMAGE_FALLBACK_MODEL: 'openai:gpt-image',
      BAZILION_FALLBACK_MODEL: 'llama-swap:small-one',
      BAZILION_MEMORY_EMBEDDINGS: 'llama-swap:embed',
      BAZILION_MEMORY_RERANKER_FALLBACK: 'llama-swap:rerank',
      BAZILION_COMMAND_REVIEW_MODEL: 'openai:gpt',
      MODEL_CONTEXT_WINDOWS: '{"llama-swap:chat":32768,"lmstudio:test":8192}',
      PROVIDER_CHECKS:
        '{"llama-swap":{"ok":true,"at":7,"model":"chat"},"openai":{"ok":true,"at":8,"model":"gpt"}}',
      SEARXNG_URL: 'http://127.0.0.1:8888',
    })
    const secrets = openSecrets(db, 'the bootstrap token')
    expect(secrets.list().map((row) => row.key)).toEqual(['LLAMA_SWAP_API_KEY', 'OPENAI_API_KEY'])
    expect(secrets.get('LLAMA_SWAP_API_KEY')).toBe('the-key')
    expect(secrets.get('OPENAI_API_KEY')).toBe('sk-other')
  } finally {
    db.close()
  }
})

test("Bazilion's own settings keep their values under their BAZILION_ names", () => {
  const path = join(home, 'bazilion.db')
  writeUnversionedHome(path)
  const seed = openDb(path)
  seed.raw.exec(`
    INSERT INTO config (key, value, updated_at) VALUES
      ('BROWSER_ENABLED', 'false', 1), ('BROWSER_ATTACH_URL', 'http://127.0.0.1:9222', 1),
      ('TELEGRAM_CHAT_ID', '-100123', 1), ('BACKUP_SCHEDULE', 'daily', 1),
      ('BACKUP_DIR', '/backups', 1), ('TELEGRAM_LAST_UPDATE_ID', '42', 1),
      ('SEARXNG_URL', 'http://127.0.0.1:8888', 1), ('BAZILION_UPDATE_CHECK', 'false', 1);
  `)
  openSecrets(seed, 'the bootstrap token').set('TELEGRAM_BOT_TOKEN', '123:bot')
  openSecrets(seed, 'the bootstrap token').set('BRAVE_API_KEY', 'BSA-key')
  seed.close()
  const db = openDb(path)
  try {
    initSchema(db, { copyDir: join(home, 'upgrades') })
    expect(
      Object.fromEntries(
        openConfig(db)
          .list()
          .map((row) => [row.key, row.value]),
      ),
    ).toEqual({
      BAZILION_BROWSER_ENABLED: 'false',
      BAZILION_BROWSER_ATTACH_URL: 'http://127.0.0.1:9222',
      BAZILION_TELEGRAM_CHAT_ID: '-100123',
      BAZILION_BACKUP_SCHEDULE: 'daily',
      BAZILION_BACKUP_DIR: '/backups',
      // Not settings, or not Bazilion's: as they were.
      kept: 'yes',
      TELEGRAM_LAST_UPDATE_ID: '42',
      SEARXNG_URL: 'http://127.0.0.1:8888',
      BAZILION_UPDATE_CHECK: 'false',
    })
    const secrets = openSecrets(db, 'the bootstrap token')
    expect(secrets.list().map((row) => row.key)).toEqual([
      'BAZILION_TELEGRAM_BOT_TOKEN',
      'BRAVE_API_KEY',
    ])
    expect(secrets.get('BAZILION_TELEGRAM_BOT_TOKEN')).toBe('123:bot')
  } finally {
    db.close()
  }
})

test('the names 1.0 keeps: Attention kinds, the browser choice, approval and web search', () => {
  const path = join(home, 'bazilion.db')
  writeUnversionedHome(path)
  const seed = openDb(path)
  seed.raw.exec(`
    INSERT INTO config (key, value, updated_at) VALUES
      ('BROWSER_ATTACH', 'true', 1), ('BAZILION_BASH_APPROVAL', 'dangerous', 1),
      ('BAZILION_WEB_SEARCH_ROUTE', 'brave', 1);
    INSERT INTO attention_acknowledgements (source_kind, source_id, acknowledged_at) VALUES
      ('trigger_failure', 'run-1', 5), ('agent_loop_break', 'stop-1', 6), ('turn_failure', 't', 7);
    INSERT INTO attention_notified (source_kind, source_id, notified_at) VALUES
      ('agent_loop_break', 'stop-2', 8);
    INSERT INTO notification_settings (singleton, enabled, kinds_json, timezone)
      VALUES (1, 1, '["turn_failure","trigger_failure","agent_loop_break"]', 'UTC');
  `)
  seed.close()
  const db = openDb(path)
  try {
    initSchema(db, { copyDir: join(home, 'upgrades') })
    const config = Object.fromEntries(
      openConfig(db)
        .list()
        .map((row) => [row.key, row.value]),
    )
    expect(config).toMatchObject({
      BAZILION_BROWSER: 'chrome',
      BAZILION_BASH_APPROVAL: 'ask',
      BAZILION_WEB_SEARCH: 'brave',
    })
    expect(config).not.toHaveProperty('BAZILION_BROWSER_ATTACH')
    expect(config).not.toHaveProperty('BAZILION_WEB_SEARCH_ROUTE')
    expect(
      db.raw
        .query<{ k: string }, []>(
          "SELECT source_kind || ':' || source_id k FROM attention_acknowledgements ORDER BY k",
        )
        .all()
        .map((row) => row.k),
    ).toEqual(['exchange_stopped:stop-1', 'schedule_failure:run-1', 'turn_failure:t'])
    expect(
      db.raw.query<{ source_kind: string }, []>('SELECT source_kind FROM attention_notified').get()
        ?.source_kind,
    ).toBe('exchange_stopped')
    expect(
      db.raw.query<{ kinds_json: string }, []>('SELECT kinds_json FROM notification_settings').get()
        ?.kinds_json,
    ).toBe('["turn_failure","schedule_failure","exchange_stopped"]')
  } finally {
    db.close()
  }
})

test.each([
  ['false', 'own'],
  ['', 'own'],
  ['off', 'own'],
  ['yes', 'chrome'],
])('a browser choice stored as "%s" becomes %s', (stored, now) => {
  const path = join(home, 'bazilion.db')
  writeUnversionedHome(path)
  const seed = openDb(path)
  seed.raw
    .query("INSERT INTO config (key, value, updated_at) VALUES ('BROWSER_ATTACH', ?, 1)")
    .run(stored)
  seed.close()
  const db = openDb(path)
  try {
    initSchema(db, { copyDir: join(home, 'upgrades') })
    expect(openConfig(db).get('BAZILION_BROWSER')).toBe(now)
  } finally {
    db.close()
  }
})

test('a home without a Default Team, or with an empty one, starts with no About you', () => {
  for (const [name, defaultTeam] of [
    ['none', ''],
    [
      'blank',
      "INSERT INTO teams (id, name, user_md, created_at) VALUES ('default', 'D', '  ', 5);",
    ],
  ] as const) {
    const path = join(home, `${name}.db`)
    writeUnversionedHome(path)
    const seed = openDb(path)
    seed.raw.exec(`${defaultTeam} UPDATE teams SET user_md = 'Kept' WHERE id = 'team';`)
    seed.close()
    const db = openDb(path)
    try {
      initSchema(db, { copyDir: join(home, `upgrades-${name}`) })
      expect(db.raw.query('SELECT text FROM about_you').all(), name).toEqual([])
      expect(
        db.raw.query<{ user_md: string }, []>("SELECT user_md FROM teams WHERE id = 'team'").get(),
        name,
      ).toEqual({ user_md: 'Kept' })
      if (defaultTeam) {
        // Blank text is not moved, and not tidied away either.
        expect(
          db.raw
            .query<{ user_md: string }, []>("SELECT user_md FROM teams WHERE id = 'default'")
            .get(),
        ).toEqual({ user_md: '  ' })
      }
    } finally {
      db.close()
    }
  }
})

test('an upgrade keeps every row, copies the database first and stamps the new version', () => {
  const path = join(home, 'bazilion.db')
  writeUnversionedHome(path)
  const db = openDb(path)
  try {
    const outcome = initSchema(db, { copyDir: join(home, 'upgrades'), plan: planWith(migrationV2) })
    expect(outcome).toMatchObject({ kind: 'upgraded', from: 1, to: 2 })
    expect(userVersion(db)).toBe(2)
    expect(columns(db, 'config')).toContain('note')
    expect(columns(db, 'agent_triggers')).toContain('run_at')
    expect(
      db.raw.query<{ message: string }, []>('SELECT message FROM agent_triggers').all(),
    ).toEqual([{ message: 'Morning summary' }])
    // The rebuilt table still holds the rows that point at it, and takes the new kind.
    expect(db.raw.query<{ id: string }, []>('SELECT id FROM trigger_dispatches').all()).toEqual([
      { id: 'dispatch' },
    ])
    db.raw.exec(
      "INSERT INTO agent_triggers (id, agent_id, kind, run_at, message, created_at) VALUES ('once', 'agent', 'once', 5, 'Reminder', 3)",
    )
    // Foreign keys are on again after the upgrade.
    expect(() =>
      db.raw.exec(
        "INSERT INTO agent_triggers (id, agent_id, kind, message, created_at) VALUES ('x', 'missing', 'cron', 'x', 1)",
      ),
    ).toThrow(/FOREIGN KEY/)
    // The next start finds the home current.
    expect(initSchema(db, { plan: planWith(migrationV2) })).toEqual({ kind: 'current', version: 2 })

    if (outcome.kind !== 'upgraded' || !outcome.copy) throw new Error('no copy was made')
    expect(readdirSync(join(home, 'upgrades'))).toHaveLength(1)
    expectMode(outcome.copy, 0o600)
    const copy = openDb(outcome.copy)
    try {
      expect(readHomeSchema(read(copy), userVersion(copy) ?? -1, planWith(migrationV2))).toEqual({
        kind: 'known',
        version: 1,
        stamped: false,
      })
      expect(columns(copy, 'config')).not.toContain('note')
    } finally {
      copy.close()
    }
  } finally {
    db.close()
  }
})

test.each([
  [
    'a statement that fails',
    `${migrationV2}\nINSERT INTO no_such_table VALUES (1);`,
    /002-test\.sql/,
  ],
  ['a result that is not schema.sql', 'ALTER TABLE config ADD COLUMN other TEXT;', /differs/],
  ['rows left pointing at missing rows', `${migrationV2}\nDELETE FROM agents;`, /point at rows/],
  [
    'a conflict that makes SQLite roll back by itself',
    `${migrationV2}\nINSERT OR ROLLBACK INTO teams (id, name, created_at) VALUES ('team', 'x', 1);`,
    /UNIQUE constraint failed/,
  ],
])('an upgrade with %s leaves the home as it was', (_name, sql, message) => {
  const path = join(home, 'bazilion.db')
  writeUnversionedHome(path)
  const db = openDb(path)
  try {
    const before = read(db)('SELECT type, name, sql FROM sqlite_schema ORDER BY name')
    const upgrade = () => initSchema(db, { copyDir: join(home, 'upgrades'), plan: planWith(sql) })
    expect(upgrade).toThrow(DatabaseUpgradeError)
    expect(upgrade).toThrow(message)
    expect(upgrade).toThrow(/left it unchanged/)
    expect(upgrade).not.toThrow(/no transaction is active/)
    // The copy of an unchanged home is dropped, so retries (a service restarting the daemon) do
    // not fill the disk.
    expect(readdirSync(join(home, 'upgrades'))).toEqual([])
    expect(userVersion(db)).toBe(0)
    expect(read(db)('SELECT type, name, sql FROM sqlite_schema ORDER BY name')).toEqual(before)
    expect(db.raw.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM agents').get()).toEqual({
      n: 1,
    })
    expect(db.raw.query<{ foreign_keys: number }, []>('PRAGMA foreign_keys').get()).toEqual({
      foreign_keys: 1,
    })
  } finally {
    db.close()
  }
})

test('a migration that ends the transaction itself is reported as possibly kept', () => {
  const path = join(home, 'bazilion.db')
  writeUnversionedHome(path)
  const db = openDb(path)
  try {
    // A bare END is allowed in a file (a trigger ends with one), so only running it shows this.
    const plan = planWith('ALTER TABLE config ADD COLUMN note TEXT;\nEND;')
    const upgrade = () => initSchema(db, { copyDir: join(home, 'upgrades'), plan })
    expect(upgrade).toThrow(/part of the upgrade may have been kept/)
    const copies = readdirSync(join(home, 'upgrades'))
    expect(copies).toHaveLength(1)
    // The next start points at the copy before it mentions a reset.
    expect(upgrade).toThrow(IncompatibleDatabaseError)
    expect(upgrade).toThrow(`(the latest: ${join(home, 'upgrades', copies[0] ?? '')})`)
  } finally {
    db.close()
  }
})

test('a check that fails before an upgrade leaves nothing written', () => {
  const path = join(home, 'bazilion.db')
  writeUnversionedHome(path)
  const db = openDb(path)
  try {
    const refuse = () => {
      throw new Error('auth.json does not belong to this database')
    }
    expect(() =>
      initSchema(db, {
        copyDir: join(home, 'upgrades'),
        plan: planWith(migrationV2),
        beforeUpgrade: refuse,
      }),
    ).toThrow(/auth\.json/)
    expect(existsSync(join(home, 'upgrades'))).toBe(false)
    expect(userVersion(db)).toBe(0)
    expect(columns(db, 'config')).not.toContain('note')
  } finally {
    db.close()
  }
})

test('a home a newer release upgraded is refused untouched, without reset advice', () => {
  const db = openDb(join(home, 'bazilion.db'))
  try {
    initSchema(db)
    db.raw.exec(`PRAGMA user_version = ${shipped.migrations.length + 1}`)
    expect(() => initSchema(db)).toThrow(NewerDatabaseError)
    expect(() => initSchema(db)).toThrow(/a newer release has upgraded/)
    expect(() => initSchema(db)).not.toThrow(/uninstall/)
    expect(userVersion(db)).toBe(shipped.migrations.length + 1)
  } finally {
    db.close()
  }
})

test('a home whose schema is not the one its version names is refused', () => {
  const path = join(home, 'bazilion.db')
  writeUnversionedHome(path)
  const db = openDb(path)
  try {
    db.raw.exec('PRAGMA user_version = 1')
    db.raw.exec('ALTER TABLE teams ADD COLUMN smuggled TEXT')
    expect(() => initSchema(db, { plan: planWith(migrationV2) })).toThrow(IncompatibleDatabaseError)
    expect(columns(db, 'config')).not.toContain('note')
  } finally {
    db.close()
  }
})

test('migrations must be numbered from 001 without gaps', () => {
  const dir = join(home, 'migrations')
  mkdirSync(dir)
  const url = pathToFileURL(`${dir}/`)
  expect(() => loadMigrations(url)).toThrow(/not even the baseline/)
  writeFileSync(join(dir, '001-baseline.sql'), 'CREATE TABLE a (id TEXT);')
  writeFileSync(join(dir, '003-skipped.sql'), 'CREATE TABLE b (id TEXT);')
  expect(() => loadMigrations(url)).toThrow(/found 003-skipped\.sql/)
  rmSync(join(dir, '003-skipped.sql'))
  writeFileSync(join(dir, '002 Bad Name.sql'), 'CREATE TABLE b (id TEXT);')
  expect(() => loadMigrations(url)).toThrow(/found 002 Bad Name\.sql/)
  rmSync(join(dir, '002 Bad Name.sql'))
  writeFileSync(join(dir, '002-added.sql'), 'CREATE TABLE b (id TEXT);')
  expect(loadMigrations(url).map((migration) => migration.version)).toEqual([1, 2])
})

test.each([
  ['BEGIN', 'BEGIN;\nCREATE TABLE b (id TEXT);\nCOMMIT;'],
  ['COMMIT', 'CREATE TABLE b (id TEXT);\ncommit;'],
  ['PRAGMA FOREIGN_KEYS', 'PRAGMA foreign_keys = OFF;\nCREATE TABLE b (id TEXT);'],
  ['PRAGMA USER_VERSION', 'CREATE TABLE b (id TEXT); PRAGMA user_version = 9;'],
  ['VACUUM', 'CREATE TABLE b (id TEXT);\n  VACUUM;'],
])('a migration may not contain %s: the upgrade owns them', (word, sql) => {
  const dir = join(home, 'migrations')
  mkdirSync(dir)
  writeFileSync(join(dir, '001-baseline.sql'), 'CREATE TABLE a (id TEXT);')
  writeFileSync(join(dir, '002-bad.sql'), sql)
  expect(() => loadMigrations(pathToFileURL(`${dir}/`))).toThrow(
    `002-bad.sql must not contain ${word}`,
  )
})

test('a trigger, with its own BEGIN and END, is allowed in a migration', () => {
  const dir = join(home, 'migrations')
  mkdirSync(dir)
  writeFileSync(join(dir, '001-baseline.sql'), 'CREATE TABLE a (id TEXT);')
  writeFileSync(
    join(dir, '002-trigger.sql'),
    '-- BEGIN in a comment is fine too\nCREATE TRIGGER t AFTER INSERT ON a BEGIN\n  DELETE FROM a;\nEND;',
  )
  expect(loadMigrations(pathToFileURL(`${dir}/`))).toHaveLength(2)
})

// A shipped migration must never change: homes already upgraded by it would no longer match.
// Add each migration here once a release has shipped it.
const SHIPPED_MIGRATIONS: Record<string, string> = {
  // The schema of 0.26.0 to 0.62.0 (`git show bazilion@0.62.0:apps/daemon/src/core/db/schema.sql`),
  // with a header comment of its own.
  '001-baseline.sql': '1f424c75254ed4e4cfc51a9eb34b6cfef13025f01726681b6b12983c44e0d015',
  // 0.63.0: the remembered command rules.
  '002-command-rules.sql': '29a3e16e5c0b4a047e92a9f65951cf1318f2aad548d2cecee16ffbfe53d4e5ef',
  // 0.64.0: one-time schedules, the conversation a schedule runs in, who set it.
  '003-agent-schedules.sql': '3893ecdd4cf151621a28d488e6bb08417c64beec454d368a04d9ef227133fe0f',
  // 0.65.0: the order of Teams and Agents in the list.
  '004-list-order.sql': '19e4a57a7fa18185b573fbb1955531fe2dde6314ca51d516a9c1ce6d8659de34',
  // 0.66.0: reviewed learning removed.
  '005-no-reviewed-learning.sql':
    '18f3bc326f9e345d5deac2801a1f567129f930259229aa307c8c304bb22b215c',
  // 0.70.0: About you for every Team, and who wrote a skill.
  '006-about-you.sql': '180499d88e9b1c416383eb2cd7870e151c47650ec552afd5e070ef964e4e39b9',
  '007-skill-authors.sql': 'fdb8b125456f5ffe25c71640ec3248e5b0addf8d49879cc1546fa32af75b3dc5',
  // 0.70.1: a Team template remembers whether its Teams read About you.
  '008-team-template-about-you.sql':
    'c00af212489efa16b7471f8545b1b067d069a5a03939596565c3edefb5ed3d40',
  // 0.71.0: the browsers that are notified while Bazilion is closed.
  '009-push-subscriptions.sql': '4aa341742f5cc031f78f8e2fbb9e477824f9dab9ea4972a2e4163c8dfce2cbb2',
  // 0.72.0: a schedule's runs are told to the owner's devices, unless it is quiet.
  '010-schedule-notifications.sql':
    'c8a9514dea5b5230d47f4eab39b8b4dd4b41da26660a4a24ef531c0089e0219b',
  // 0.74.0: Bazilion's own settings under BAZILION_ names.
  '011-bazilion-setting-names.sql':
    'ce5297cf7529e8aafc49993e8e1872a841f814d3abe9392c508a2dd239c390e1',
  // 0.76.0: a message keeps the conversation it was sent from.
  '012-message-conversation.sql':
    'afd7801e04d502b78fd4213bf2fc62caf673fbe0890445d23a78d4cd304f3ad7',
  // 0.77.0: the names 1.0 keeps (Attention kinds, the browser choice, approval, web search).
  '013-names-before-1-0.sql': '89c398743da0eb2fa494621704774030098d7f072821e2516c40f7e060972313',
  // 0.84.0: a connection that lets its sender only answer.
  '014-answers-only-connections.sql':
    '710ef76cf2c2ce50d93f33d6d0acf4e858b534510c56a823221705aa44148221',
  // 0.85.0: an Agent's own fallback model.
  '015-agent-fallback-model.sql':
    '8522e528c8a2fa182c200af2b397a78f5cabbe834151c4ad75ecec0bf2b21acc',
  // 0.86.0: saved results are files in the home.
  '016-results-in-files.sql': 'c1cac472e444f316bcadff38fb9098730c0f211529cb04f046725209fb203f38',
  // 0.89.0: templates hold reasoning, a fallback and schedules.
  '017-templates-as-agents.sql': '3577b922419c92629d285185db453d700251a11bc7fdd6fd7b896018ef4b64ee',
  // 0.94.0: descriptions of the folders of a Team's memory.
  '018-memory-folders.sql': 'b05d947a638b756f61c4af1179f90934299a97c6beaf819fa71d147e2d53b136',
  // 0.99.0: a state for each message between Agents, and the conversation a request opens.
  '019-requests-between-agents.sql':
    'a3bafff987aa53f0fef7dce4aa9bc7d4fdf80514720370cdec67441142f98627',
  // 0.99.4: a model and a fallback of each media ability, for templates and Agents.
  '020-models-per-ability.sql': '65b8257f28917332c1305bbc01b323c6d101e99ea7d0aef23802536a1081bad1',
  // 0.99.6: reasoning left to the model's own default, and the `max` level.
  '021-model-default-reasoning.sql':
    '4b5b931a5d44ce95cea15732e5a90dad213f1a7021b7879e2ed525c52bcce1bf',
  // 0.103.0: the provider that was multi-gufo is llama-swap.
  '022-llama-swap.sql': 'cf68ccf015a32ad2e31510f90b7e8dbfa3d13ee4fe3a762a1e21fdfe9b6422d0',
  // 0.104.0: what waits for the owner and the turns that run, kept through a stop.
  '023-turns-that-last.sql': '680658dc77e4c1a502be30e63c08fcd4c4ffadc75e1f7cc10feb3799fdd8beab',
  // 0.107.0: the five abilities only a server of one's own does, for templates and Agents.
  '024-more-kinds-of-models.sql':
    'abed9a339855503f53d9abe3bcea8ad676416ab5e55dfd5c2327da2a76443a32',
}

test('migrations that releases shipped are unchanged', () => {
  for (const [name, sha256] of Object.entries(SHIPPED_MIGRATIONS)) {
    const migration = shipped.migrations.find((candidate) => candidate.name === name)
    expect(migration, name).toBeDefined()
    expect(
      createHash('sha256')
        .update(migration?.sql ?? '')
        .digest('hex'),
      name,
    ).toBe(sha256)
  }
})
