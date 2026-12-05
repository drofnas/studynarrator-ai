import { randomUUID } from "node:crypto";
import { chmod, mkdir, readdir, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import {
  DATABASE_SCHEMA_VERSION,
  DEFAULT_RETENTION_SETTINGS,
  GLOBAL_LEXICON_BUILT_INS,
  type PersistenceBackup,
} from "@studynarrator/shared-types";
import { MigrationFailureError, SchemaTooNewError } from "./errors.js";
import {
  V1_GLOBAL_EXACT_TERM_LEXICON,
  V1_SYSTEM_TIMING,
  V10_GLOBAL_EXACT_TERM_LEXICON,
  V11_GLOBAL_EXACT_TERM_COLLISION_RECONCILIATION,
  V12_GLOBAL_LEXICON_RECONCILIATION,
  V14_GLOBAL_LEXICON_RECONCILIATION,
  V3_GLOBAL_NAMED_SENSE_LEXICON,
} from "./migrationSeeds.js";

interface StatementLike<BindParameters extends unknown[], Result> {
  run(...parameters: BindParameters): { changes?: number | bigint };
  get(...parameters: BindParameters): Result | undefined;
  all(...parameters: BindParameters): Result[];
}

export interface DatabaseLike {
  exec(sql: string): void;
  pragma(source: string, options?: { simple?: boolean }): void;
  prepare<
    BindParameters extends unknown[] | object = unknown[],
    Result = unknown,
  >(
    sql: string,
  ): BindParameters extends unknown[]
    ? StatementLike<BindParameters, Result>
    : StatementLike<[BindParameters], Result>;
  backup(destinationFile: string): Promise<unknown>;
  close(): void;
}

export interface DatabaseConstructor {
  new (
    path: string,
    options?: { readonly?: boolean; fileMustExist?: boolean },
  ): DatabaseLike;
}

export interface Migration {
  version: number;
  name: string;
  up(database: DatabaseLike): void;
}

export interface PersistenceLogger {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

const BASELINE_SCHEMA_SQL = `
  CREATE TABLE schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL
  );
  CREATE TABLE diagnostic_kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE speaches_connection (
    singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
    base_url TEXT,
    default_model_id TEXT,
    default_voice_id TEXT,
    timeout_seconds INTEGER NOT NULL CHECK (timeout_seconds BETWEEN 1 AND 600),
    retry_count INTEGER NOT NULL CHECK (retry_count BETWEEN 0 AND 5),
    response_format TEXT NOT NULL CHECK (response_format = 'wav'),
    supplied_url_form TEXT NOT NULL CHECK (supplied_url_form IN ('root', 'v1', 'unconfigured')),
    last_tested_at TEXT,
    last_successful_test_at TEXT,
    last_test_summary_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE connection_setup (
    singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
    onboarding_completed_at TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE system_timing (
    singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
    paragraph_transition_mode TEXT NOT NULL CHECK (paragraph_transition_mode IN ('none', 'preset', 'duration')),
    paragraph_transition_pause_id TEXT CHECK (paragraph_transition_pause_id IN ('pause_short', 'pause_medium', 'pause_long')),
    paragraph_transition_duration_ms INTEGER CHECK (paragraph_transition_duration_ms BETWEEN 0 AND 30000),
    speaker_change_transition_mode TEXT NOT NULL CHECK (speaker_change_transition_mode IN ('none', 'preset', 'duration')),
    speaker_change_transition_pause_id TEXT CHECK (speaker_change_transition_pause_id IN ('pause_short', 'pause_medium', 'pause_long')),
    speaker_change_transition_duration_ms INTEGER CHECK (speaker_change_transition_duration_ms BETWEEN 0 AND 30000),
    section_transition_mode TEXT NOT NULL CHECK (section_transition_mode IN ('none', 'preset', 'duration')),
    section_transition_pause_id TEXT CHECK (section_transition_pause_id IN ('pause_short', 'pause_medium', 'pause_long')),
    section_transition_duration_ms INTEGER CHECK (section_transition_duration_ms BETWEEN 0 AND 30000),
    updated_at TEXT NOT NULL
  );

  CREATE TABLE system_pause_presets (
    pause_id TEXT PRIMARY KEY CHECK (pause_id IN ('pause_short', 'pause_medium', 'pause_long')),
    ordinal INTEGER NOT NULL UNIQUE CHECK (ordinal BETWEEN 0 AND 2),
    duration_ms INTEGER NOT NULL CHECK (duration_ms BETWEEN 0 AND 30000),
    description TEXT NOT NULL
  );

  CREATE TABLE ignored_diagnostic_patterns (
    code TEXT NOT NULL,
    pattern TEXT NOT NULL,
    ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
    created_at TEXT NOT NULL,
    PRIMARY KEY (code, pattern)
  );

  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    script_source TEXT NOT NULL,
    script_hash TEXT NOT NULL CHECK (length(script_hash) = 64),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE speaker_mappings (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    speaker_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
    display_name TEXT NOT NULL,
    voice_id TEXT,
    speed REAL NOT NULL,
    gain_db REAL NOT NULL,
    role_description TEXT NOT NULL,
    sample_text TEXT NOT NULL,
    PRIMARY KEY (project_id, speaker_id)
  );

  CREATE TABLE lexicon_entries (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL CHECK (scope IN ('global', 'project')),
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
    entry_type TEXT NOT NULL CHECK (entry_type IN ('exactTerm', 'exactPhrase', 'namedSense')),
    display_text TEXT NOT NULL,
    sense_id TEXT,
    spoken_text TEXT NOT NULL,
    case_sensitive INTEGER NOT NULL CHECK (case_sensitive IN (0, 1)),
    whole_word INTEGER NOT NULL CHECK (whole_word IN (0, 1)),
    priority INTEGER NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    notes TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (
      (scope = 'global' AND project_id IS NULL)
      OR (scope = 'project' AND project_id IS NOT NULL)
    ),
    CHECK (
      (entry_type = 'namedSense' AND sense_id IS NOT NULL)
      OR (entry_type != 'namedSense' AND sense_id IS NULL)
    )
  );

  CREATE TABLE voice_catalog_overrides (
    model_id TEXT NOT NULL,
    voice_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
    label TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    favorite INTEGER NOT NULL CHECK (favorite IN (0, 1)),
    language TEXT,
    locale TEXT,
    accent TEXT,
    category TEXT,
    style TEXT,
    sample_text TEXT,
    PRIMARY KEY (model_id, voice_id)
  );

  CREATE TABLE render_jobs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    plan_id TEXT NOT NULL,
    retry_of_render_id TEXT REFERENCES render_jobs(id) ON DELETE SET NULL,
    state TEXT NOT NULL CHECK (state IN ('queued','validating','synthesizing','assembling','normalizing','encoding','writing_artifacts','complete','failed','canceled')),
    progress_json TEXT NOT NULL,
    error_json TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT
  );

  CREATE TABLE render_segments (
    render_id TEXT NOT NULL REFERENCES render_jobs(id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL CHECK (ordinal > 0),
    segment_type TEXT NOT NULL CHECK (segment_type IN ('section','speech','pause')),
    state TEXT NOT NULL CHECK (state IN ('pending','complete','failed','skipped')),
    cache_status TEXT CHECK (cache_status IN ('hit','miss')),
    audio_duration_ms INTEGER CHECK (audio_duration_ms >= 0),
    error_json TEXT,
    audio_file_name TEXT,
    audio_path TEXT,
    audio_size_bytes INTEGER CHECK (audio_size_bytes IS NULL OR audio_size_bytes > 0),
    audio_checksum TEXT CHECK (audio_checksum IS NULL OR length(audio_checksum) = 64),
    PRIMARY KEY (render_id, ordinal)
  );

  CREATE TABLE render_artifacts (
    id TEXT PRIMARY KEY,
    render_id TEXT NOT NULL REFERENCES render_jobs(id) ON DELETE CASCADE,
    artifact_type TEXT NOT NULL CHECK (artifact_type IN ('mp3','originalScript','readableTranscript','ttsTranscript','manifest','projectSnapshot','checksums')),
    file_name TEXT NOT NULL,
    path TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
    checksum TEXT NOT NULL CHECK (length(checksum) = 64),
    duration_ms INTEGER CHECK (duration_ms >= 0),
    created_at TEXT NOT NULL,
    UNIQUE (render_id, artifact_type)
  );

  CREATE INDEX render_jobs_project_created_idx ON render_jobs(project_id, created_at DESC);
  CREATE INDEX render_jobs_state_created_idx ON render_jobs(state, created_at ASC);
  CREATE INDEX render_artifacts_render_idx ON render_artifacts(render_id, artifact_type);

  CREATE INDEX projects_updated_at_idx ON projects(updated_at DESC, id ASC);
  CREATE INDEX lexicon_project_idx ON lexicon_entries(project_id, ordinal);
`;

function applyBaseline(database: DatabaseLike): void {
  database.exec(BASELINE_SCHEMA_SQL);
  const timestamp = new Date().toISOString();
  database
    .prepare(
      `
    INSERT INTO speaches_connection (
      singleton_id, base_url, default_model_id, default_voice_id, timeout_seconds, retry_count,
      response_format, supplied_url_form, last_tested_at, last_successful_test_at,
      last_test_summary_json, created_at, updated_at
    ) VALUES (1, NULL, NULL, NULL, 120, 2, 'wav', 'unconfigured', NULL, NULL, NULL, ?, ?)
  `,
    )
    .run(timestamp, timestamp);
  database
    .prepare(
      `
    INSERT INTO connection_setup (singleton_id, onboarding_completed_at, updated_at)
    VALUES (1, NULL, ?)
  `,
    )
    .run(timestamp);

  const transition = (setting: {
    mode: string;
    pauseId?: string;
    durationMs?: number;
  }): [string, string | null, number | null] => {
    if (setting.mode === "none") return [setting.mode, null, null];
    if (setting.mode === "preset")
      return [setting.mode, setting.pauseId ?? null, null];
    return [setting.mode, null, setting.durationMs ?? null];
  };
  database
    .prepare(
      `
    INSERT INTO system_timing (
      singleton_id,
      paragraph_transition_mode, paragraph_transition_pause_id, paragraph_transition_duration_ms,
      speaker_change_transition_mode, speaker_change_transition_pause_id, speaker_change_transition_duration_ms,
      section_transition_mode, section_transition_pause_id, section_transition_duration_ms, updated_at
    ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
    )
    .run(
      ...transition(V1_SYSTEM_TIMING.transitionPauses.paragraph),
      ...transition(V1_SYSTEM_TIMING.transitionPauses.speakerChange),
      ...transition(V1_SYSTEM_TIMING.transitionPauses.section),
      timestamp,
    );
  const insertPause = database.prepare(
    "INSERT INTO system_pause_presets (pause_id, ordinal, duration_ms, description) VALUES (?, ?, ?, ?)",
  );
  V1_SYSTEM_TIMING.pausePresets.forEach((pause, ordinal) => {
    insertPause.run(
      pause.pauseId,
      ordinal,
      pause.durationMs,
      pause.description,
    );
  });
  const insertLexicon = database.prepare(`
    INSERT INTO lexicon_entries (
      id, scope, project_id, ordinal, entry_type, display_text, sense_id, spoken_text,
      case_sensitive, whole_word, priority, enabled, notes, created_at, updated_at
    ) VALUES (?, 'global', NULL, ?, ?, ?, ?, ?, 0, 1, 0, ?, '', ?, ?)
  `);
  V1_GLOBAL_EXACT_TERM_LEXICON.forEach((entry, ordinal) => {
    insertLexicon.run(
      entry.id,
      ordinal,
      entry.entryType,
      entry.displayText,
      null,
      entry.spokenText,
      entry.enabled ? 1 : 0,
      timestamp,
      timestamp,
    );
  });
}

function reconcileGlobalBuiltInLexicon(database: DatabaseLike): void {
  const timestamp = new Date().toISOString();
  const builtInIds = new Set(GLOBAL_LEXICON_BUILT_INS.map(({ id }) => id));
  const removedBuiltInIds = [
    "10000000-0000-4000-8000-000000000001",
    "10000000-0000-4000-8000-000000000002",
    "10000000-0000-4000-8000-000000000003",
    "10000000-0000-4000-8000-000000000004",
    "10000000-0000-4000-8000-000000000005",
    "10000000-0000-4000-8000-000000000006",
    "10000000-0000-4000-8000-000000000023",
    "10000000-0000-4000-8000-000000000024",
  ];
  // Migration 8 derives its IDs from the then-current catalog. Mark these
  // historical seed IDs before removing them so a fresh v1-to-v9 migration
  // and an upgrade from v8 have the same built-in classification.
  database
    .prepare(
      `UPDATE lexicon_entries SET entry_kind = 'builtIn'
       WHERE scope = 'global' AND id IN (${removedBuiltInIds.map(() => "?").join(", ")})`,
    )
    .run(...removedBuiltInIds);
  const deleteRemoved = database.prepare(
    `DELETE FROM lexicon_entries
     WHERE scope = 'global' AND entry_kind = 'builtIn' AND id = ?`,
  );
  const existingBuiltIns = database
    .prepare(
      `SELECT id FROM lexicon_entries
       WHERE scope = 'global' AND entry_kind = 'builtIn'`,
    )
    .all() as Array<{ id: string }>;
  for (const { id } of existingBuiltIns) {
    if (!builtInIds.has(id)) deleteRemoved.run(id);
  }

  const updateBuiltIn = database.prepare(`
    UPDATE lexicon_entries
    SET ordinal = ?, entry_type = ?, display_text = ?, sense_id = ?, spoken_text = ?,
        case_sensitive = ?, whole_word = ?, priority = ?, notes = ?, updated_at = ?
    WHERE id = ? AND scope = 'global' AND entry_kind = 'builtIn'
  `);
  const insertBuiltIn = database.prepare(`
    INSERT INTO lexicon_entries (
      id, scope, project_id, entry_kind, ordinal, entry_type, display_text, sense_id,
      spoken_text, case_sensitive, whole_word, priority, enabled, notes, created_at, updated_at
    ) VALUES (?, 'global', NULL, 'builtIn', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const entryExists = database.prepare(
    "SELECT id FROM lexicon_entries WHERE id = ?",
  );
  const reassignUserOwnedEntry = database.prepare(
    "UPDATE lexicon_entries SET id = ? WHERE id = ? AND entry_kind != 'builtIn'",
  );
  const reassignNewBuiltInCollision = database.prepare(
    "UPDATE lexicon_entries SET id = ?, entry_kind = 'custom' WHERE id = ?",
  );
  const nextCollisionFreeId = (): string => {
    let id = randomUUID();
    while (entryExists.get(id) !== undefined) id = randomUUID();
    return id;
  };
  // Migration 8 classified rows by the current catalog IDs. These IDs were
  // introduced only in migration 9, so any existing occupant is user data.
  for (const id of [
    "10000000-0000-4000-8000-000000000045",
    "10000000-0000-4000-8000-000000000046",
    "10000000-0000-4000-8000-000000000047",
  ]) {
    if (entryExists.get(id) !== undefined)
      reassignNewBuiltInCollision.run(nextCollisionFreeId(), id);
  }
  GLOBAL_LEXICON_BUILT_INS.forEach((entry, ordinal) => {
    const senseId = entry.entryType === "namedSense" ? entry.senseId : null;
    const values = [
      ordinal,
      entry.entryType,
      entry.displayText,
      senseId,
      entry.spokenText,
      entry.caseSensitive ? 1 : 0,
      entry.wholeWord ? 1 : 0,
      entry.priority,
      entry.notes,
      timestamp,
      entry.id,
    ] as const;
    if (Number(updateBuiltIn.run(...values).changes ?? 0) > 0) return;
    if (entryExists.get(entry.id) !== undefined)
      reassignUserOwnedEntry.run(nextCollisionFreeId(), entry.id);
    insertBuiltIn.run(
      entry.id,
      ordinal,
      entry.entryType,
      entry.displayText,
      senseId,
      entry.spokenText,
      entry.caseSensitive ? 1 : 0,
      entry.wholeWord ? 1 : 0,
      entry.priority,
      entry.enabled ? 1 : 0,
      entry.notes,
      timestamp,
      timestamp,
    );
  });
}

function reconcileV10GlobalBuiltInLexicon(database: DatabaseLike): void {
  const removedV10BuiltInIds = [
    "10000000-0000-4000-8000-000000000037",
    "10000000-0000-4000-8000-000000000038",
  ];
  const additionIds = V10_GLOBAL_EXACT_TERM_LEXICON.map(({ id }) => id);
  const additionsAlreadySeeded = database
    .prepare(
      `SELECT count(*) AS count FROM lexicon_entries
       WHERE scope = 'global' AND entry_kind = 'builtIn'
         AND id IN (${additionIds.map(() => "?").join(", ")})`,
    )
    .get(...additionIds) as { count: number };

  // Fresh databases run migration 9 against the current catalog, so their new
  // entries are already ordered. Released v9 databases need the tail closed
  // after the two removed entries before the additions are appended.
  if (additionsAlreadySeeded.count !== additionIds.length) {
    database
      .prepare(
        `UPDATE lexicon_entries SET ordinal = ordinal - 2
         WHERE scope = 'global' AND entry_kind = 'builtIn' AND ordinal > 29`,
      )
      .run();
  }

  // Migration 8 derives built-in ownership from the current catalog. Mark the
  // released-v9 entries explicitly so fresh and upgraded databases both remove
  // only the built-in rows.
  database
    .prepare(
      `UPDATE lexicon_entries SET entry_kind = 'builtIn'
       WHERE scope = 'global' AND id IN (${removedV10BuiltInIds.map(() => "?").join(", ")})`,
    )
    .run(...removedV10BuiltInIds);
  database
    .prepare(
      `DELETE FROM lexicon_entries
       WHERE scope = 'global' AND entry_kind = 'builtIn'
         AND id IN (${removedV10BuiltInIds.map(() => "?").join(", ")})`,
    )
    .run(...removedV10BuiltInIds);

  const timestamp = new Date().toISOString();
  const entryExists = database.prepare(
    "SELECT id FROM lexicon_entries WHERE id = ?",
  );
  const reassignUserOwnedEntry = database.prepare(
    "UPDATE lexicon_entries SET id = ? WHERE id = ? AND entry_kind != 'builtIn'",
  );
  const updateBuiltIn = database.prepare(`
    UPDATE lexicon_entries
    SET ordinal = ?, entry_type = ?, display_text = ?, sense_id = NULL, spoken_text = ?,
        case_sensitive = ?, whole_word = ?, priority = ?, notes = ?, updated_at = ?
    WHERE id = ? AND scope = 'global' AND entry_kind = 'builtIn'
  `);
  const insertBuiltIn = database.prepare(`
    INSERT INTO lexicon_entries (
      id, scope, project_id, entry_kind, ordinal, entry_type, display_text, sense_id,
      spoken_text, case_sensitive, whole_word, priority, enabled, notes, created_at, updated_at
    ) VALUES (?, 'global', NULL, 'builtIn', ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const nextCollisionFreeId = (): string => {
    let id = randomUUID();
    while (entryExists.get(id) !== undefined) id = randomUUID();
    return id;
  };
  for (const entry of V10_GLOBAL_EXACT_TERM_LEXICON) {
    const values = [
      entry.ordinal,
      entry.entryType,
      entry.displayText,
      entry.spokenText,
      entry.caseSensitive ? 1 : 0,
      entry.wholeWord ? 1 : 0,
      entry.priority,
      entry.notes,
      timestamp,
      entry.id,
    ] as const;
    if (Number(updateBuiltIn.run(...values).changes ?? 0) > 0) continue;
    if (entryExists.get(entry.id) !== undefined)
      reassignUserOwnedEntry.run(nextCollisionFreeId(), entry.id);
    insertBuiltIn.run(
      entry.id,
      entry.ordinal,
      entry.entryType,
      entry.displayText,
      entry.spokenText,
      entry.caseSensitive ? 1 : 0,
      entry.wholeWord ? 1 : 0,
      entry.priority,
      entry.enabled ? 1 : 0,
      entry.notes,
      timestamp,
      timestamp,
    );
  }
}

function reconcileV11GlobalBuiltInCollisions(database: DatabaseLike): void {
  const matchingCustomEntries = database.prepare<
    [string, string, number, number, number, string],
    { id: string; enabled: number; updated_at: string }
  >(`
    SELECT id, enabled, updated_at
    FROM lexicon_entries
    WHERE scope = 'global' AND project_id IS NULL AND entry_kind = 'custom'
      AND entry_type = 'exactTerm' AND display_text = ? AND sense_id IS NULL
      AND spoken_text = ? AND case_sensitive = ? AND whole_word = ?
      AND priority = ? AND notes = ?
    ORDER BY created_at, id
  `);
  const builtInExists = database.prepare<[string], { id: string }>(`
    SELECT id FROM lexicon_entries
    WHERE id = ? AND scope = 'global' AND entry_kind = 'builtIn'
  `);
  const restoreEnabledState = database.prepare<[number, string, string]>(`
    UPDATE lexicon_entries SET enabled = ?, updated_at = ?
    WHERE id = ? AND scope = 'global' AND entry_kind = 'builtIn'
  `);
  const deleteCustomEntry = database.prepare<[string]>(`
    DELETE FROM lexicon_entries WHERE id = ? AND entry_kind = 'custom'
  `);

  for (const entry of V11_GLOBAL_EXACT_TERM_COLLISION_RECONCILIATION) {
    if (builtInExists.get(entry.id) === undefined) continue;
    const duplicates = matchingCustomEntries.all(
      entry.displayText,
      entry.spokenText,
      entry.caseSensitive ? 1 : 0,
      entry.wholeWord ? 1 : 0,
      entry.priority,
      entry.notes,
    );
    // Migration 9 could create at most one displaced copy per built-in ID. If
    // there is more than one exact match, ownership is ambiguous, so preserve
    // the rows instead of guessing which one came from the migration.
    if (duplicates.length !== 1) continue;
    const [duplicate] = duplicates;
    if (duplicate === undefined) continue;
    restoreEnabledState.run(duplicate.enabled, duplicate.updated_at, entry.id);
    deleteCustomEntry.run(duplicate.id);
  }
}

type GlobalLexiconReconciliationEntry =
  (typeof V12_GLOBAL_LEXICON_RECONCILIATION)[number];

function reconcileGlobalLexiconEntries(
  database: DatabaseLike,
  entries: readonly GlobalLexiconReconciliationEntry[],
): void {
  const timestamp = new Date().toISOString();
  const entryExists = database.prepare(
    "SELECT id FROM lexicon_entries WHERE id = ?",
  );
  const reassignUserOwnedEntry = database.prepare(
    "UPDATE lexicon_entries SET id = ? WHERE id = ? AND entry_kind != 'builtIn'",
  );
  const updateBuiltIn = database.prepare(`
    UPDATE lexicon_entries
    SET ordinal = ?, entry_type = ?, display_text = ?, sense_id = ?, spoken_text = ?,
        case_sensitive = ?, whole_word = ?, priority = ?, notes = ?, updated_at = ?
    WHERE id = ? AND scope = 'global' AND entry_kind = 'builtIn'
  `);
  const insertBuiltIn = database.prepare(`
    INSERT INTO lexicon_entries (
      id, scope, project_id, entry_kind, ordinal, entry_type, display_text, sense_id,
      spoken_text, case_sensitive, whole_word, priority, enabled, notes, created_at, updated_at
    ) VALUES (?, 'global', NULL, 'builtIn', ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
  `);
  const nextCollisionFreeId = (): string => {
    let id = randomUUID();
    while (entryExists.get(id) !== undefined) id = randomUUID();
    return id;
  };

  for (const entry of entries) {
    const senseId =
      entry.entryType === "namedSense" ? (entry.senseId ?? null) : null;
    const values = [
      entry.ordinal,
      entry.entryType,
      entry.displayText,
      senseId,
      entry.spokenText,
      entry.caseSensitive ? 1 : 0,
      entry.wholeWord ? 1 : 0,
      entry.priority,
      entry.notes,
      timestamp,
      entry.id,
    ] as const;
    if (Number(updateBuiltIn.run(...values).changes ?? 0) > 0) continue;
    if (entryExists.get(entry.id) !== undefined)
      reassignUserOwnedEntry.run(nextCollisionFreeId(), entry.id);
    insertBuiltIn.run(
      entry.id,
      entry.ordinal,
      entry.entryType,
      entry.displayText,
      senseId,
      entry.spokenText,
      entry.caseSensitive ? 1 : 0,
      entry.wholeWord ? 1 : 0,
      entry.priority,
      entry.notes,
      timestamp,
      timestamp,
    );
  }
}

function addGlobalNamedSenseDefaults(database: DatabaseLike): void {
  const timestamp = new Date().toISOString();
  const row = database
    .prepare(
      "SELECT COALESCE(MAX(ordinal), -1) AS ordinal FROM lexicon_entries WHERE scope = 'global'",
    )
    .get() as { ordinal: number };
  let ordinal = Number(row.ordinal) + 1;
  const existing = database.prepare(`
    SELECT id FROM lexicon_entries
    WHERE scope = 'global' AND entry_type = 'namedSense'
      AND lower(display_text) = lower(?) AND lower(sense_id) = lower(?)
    LIMIT 1
  `);
  const insert = database.prepare(`
    INSERT OR IGNORE INTO lexicon_entries (
      id, scope, project_id, ordinal, entry_type, display_text, sense_id, spoken_text,
      case_sensitive, whole_word, priority, enabled, notes, created_at, updated_at
    ) VALUES (?, 'global', NULL, ?, 'namedSense', ?, ?, ?, 0, 1, 0, 1, '', ?, ?)
  `);
  for (const entry of V3_GLOBAL_NAMED_SENSE_LEXICON) {
    if (existing.get(entry.displayText, entry.senseId)) continue;
    const result = insert.run(
      entry.id,
      ordinal,
      entry.displayText,
      entry.senseId,
      entry.spokenText,
      timestamp,
      timestamp,
    );
    if (Number(result.changes ?? 0) > 0) ordinal += 1;
  }
}

export const STUDYNARRATOR_MIGRATIONS: readonly Migration[] = Object.freeze([
  { version: 1, name: "v1-baseline", up: applyBaseline },
  {
    version: 2,
    name: "project-speech-cache-lifecycle",
    up(database) {
      database.exec(`
      CREATE TABLE project_speech_cache_keys (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        cache_key TEXT NOT NULL CHECK (length(cache_key) = 64),
        PRIMARY KEY (project_id, cache_key)
      );
      CREATE TABLE speech_cache_deletion_queue (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        cache_key TEXT NOT NULL CHECK (length(cache_key) = 64),
        queued_at TEXT NOT NULL,
        PRIMARY KEY (project_id, cache_key)
      );
      CREATE INDEX speech_cache_deletion_project_idx ON speech_cache_deletion_queue(project_id, queued_at);
    `);
    },
  },
  {
    version: 3,
    name: "global-named-sense-defaults",
    up: addGlobalNamedSenseDefaults,
  },
  {
    version: 4,
    name: "neutral-speech-backend-naming",
    up(database) {
      database.exec(`
        ALTER TABLE speaches_connection RENAME TO speech_backend_connection;
        ALTER TABLE speech_backend_connection ADD COLUMN backend_id TEXT NOT NULL DEFAULT 'speaches';
      `);
    },
  },
  {
    version: 5,
    name: "voice-timing-calibration",
    up(database) {
      database.exec(`
        CREATE TABLE voice_timing_calibration (
          model_id TEXT NOT NULL,
          voice_id TEXT NOT NULL,
          milliseconds_per_normalized_character REAL NOT NULL CHECK (milliseconds_per_normalized_character > 0),
          sample_count INTEGER NOT NULL CHECK (sample_count > 0),
          updated_at TEXT NOT NULL,
          PRIMARY KEY (model_id, voice_id)
        );
      `);
    },
  },
  {
    version: 6,
    name: "retention-settings",
    up(database) {
      database.exec(`
        CREATE TABLE retention_settings (
          singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
          speech_cache_ttl TEXT NOT NULL CHECK (speech_cache_ttl IN ('8h', '24h', '7d', 'never')),
          job_snapshot_ttl TEXT NOT NULL CHECK (job_snapshot_ttl IN ('8h', '24h', '7d', 'never')),
          render_artifact_ttl TEXT NOT NULL CHECK (render_artifact_ttl IN ('8h', '24h', '7d', 'never')),
          speech_cache_size_cap_bytes INTEGER NOT NULL CHECK (typeof(speech_cache_size_cap_bytes) = 'integer' AND speech_cache_size_cap_bytes > 0),
          updated_at TEXT NOT NULL
        );
      `);
      database
        .prepare(
          `
          INSERT INTO retention_settings (
            singleton_id, speech_cache_ttl, job_snapshot_ttl, render_artifact_ttl,
            speech_cache_size_cap_bytes, updated_at
          ) VALUES (1, ?, ?, ?, ?, ?)
        `,
        )
        .run(
          DEFAULT_RETENTION_SETTINGS.speechCacheTtl,
          DEFAULT_RETENTION_SETTINGS.jobSnapshotTtl,
          DEFAULT_RETENTION_SETTINGS.renderArtifactTtl,
          DEFAULT_RETENTION_SETTINGS.speechCacheSizeCapBytes,
          new Date().toISOString(),
        );
    },
  },
  {
    version: 7,
    name: "render-pinning",
    up(database) {
      database.exec(`
        ALTER TABLE render_jobs ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1));
      `);
    },
  },
  {
    version: 8,
    name: "global-lexicon-entry-kinds",
    up(database) {
      database.exec(`
        ALTER TABLE lexicon_entries
        ADD COLUMN entry_kind TEXT NOT NULL DEFAULT 'custom'
        CHECK (entry_kind IN ('builtIn', 'custom'));
      `);
      const builtInIds = GLOBAL_LEXICON_BUILT_INS.map(({ id }) => id);
      database
        .prepare(
          `UPDATE lexicon_entries
           SET entry_kind = 'builtIn'
           WHERE scope = 'global' AND id IN (${builtInIds.map(() => "?").join(", ")})`,
        )
        .run(...builtInIds);
    },
  },
  {
    version: 9,
    name: "global-lexicon-catalog-reconciliation",
    up: reconcileGlobalBuiltInLexicon,
  },
  {
    version: 10,
    name: "global-lexicon-import-reconciliation",
    up: reconcileV10GlobalBuiltInLexicon,
  },
  {
    version: 11,
    name: "global-lexicon-collision-deduplication",
    up: reconcileV11GlobalBuiltInCollisions,
  },
  {
    version: 12,
    name: "global-lexicon-pronunciation-reconciliation",
    up(database) {
      reconcileGlobalLexiconEntries(
        database,
        V12_GLOBAL_LEXICON_RECONCILIATION,
      );
    },
  },
  {
    version: 13,
    name: "remove-render-artifact-provenance",
    up(database) {
      database.exec(`
        CREATE TABLE render_artifacts_v13 (
          id TEXT PRIMARY KEY,
          render_id TEXT NOT NULL REFERENCES render_jobs(id) ON DELETE CASCADE,
          artifact_type TEXT NOT NULL CHECK (artifact_type IN ('mp3','originalScript','readableTranscript','ttsTranscript','projectSnapshot')),
          file_name TEXT NOT NULL,
          path TEXT NOT NULL,
          size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
          duration_ms INTEGER CHECK (duration_ms >= 0),
          created_at TEXT NOT NULL,
          UNIQUE (render_id, artifact_type)
        );
        INSERT INTO render_artifacts_v13 (
          id, render_id, artifact_type, file_name, path, size_bytes, duration_ms, created_at
        ) SELECT id, render_id, artifact_type, file_name, path, size_bytes, duration_ms, created_at
          FROM render_artifacts
          WHERE artifact_type IN ('mp3','originalScript','readableTranscript','ttsTranscript','projectSnapshot');
        DROP TABLE render_artifacts;
        ALTER TABLE render_artifacts_v13 RENAME TO render_artifacts;
        CREATE INDEX render_artifacts_render_idx ON render_artifacts(render_id, artifact_type);
      `);
    },
  },
  {
    version: 14,
    name: "global-lexicon-requested-pronunciations",
    up(database) {
      reconcileGlobalLexiconEntries(
        database,
        V14_GLOBAL_LEXICON_RECONCILIATION,
      );
    },
  },
  {
    version: 15,
    name: "speaker-voice-override",
    up(database) {
      // Voices saved before script voice hints existed were chosen in Settings
      // (or filled from the default) and must keep rendering unchanged, so
      // every saved voice becomes an override that a later hint cannot replace.
      database.exec(`
        ALTER TABLE speaker_mappings
          ADD COLUMN voice_override INTEGER NOT NULL DEFAULT 0
          CHECK (voice_override IN (0, 1));
        UPDATE speaker_mappings SET voice_override = 1 WHERE voice_id IS NOT NULL;
      `);
    },
  },
  {
    version: 16,
    name: "multiple-speech-services",
    up(database) {
      // ADR 0003: the single connection becomes the first of an ordered list
      // of services. It keeps every setting under the ID and short name
      // `speaches`, and every saved voice keeps rendering on it.
      database.exec(`
        CREATE TABLE speech_services (
          id TEXT PRIMARY KEY,
          short_name TEXT NOT NULL UNIQUE COLLATE NOCASE
            CHECK (length(short_name) BETWEEN 1 AND 32),
          backend_id TEXT NOT NULL CHECK (backend_id IN ('speaches', 'mlxAudio')),
          position INTEGER NOT NULL CHECK (position >= 0),
          base_url TEXT,
          default_model_id TEXT,
          default_voice_id TEXT,
          timeout_seconds INTEGER NOT NULL CHECK (timeout_seconds BETWEEN 1 AND 600),
          retry_count INTEGER NOT NULL CHECK (retry_count BETWEEN 0 AND 5),
          response_format TEXT NOT NULL CHECK (response_format = 'wav'),
          supplied_url_form TEXT NOT NULL CHECK (supplied_url_form IN ('root', 'v1', 'unconfigured')),
          last_tested_at TEXT,
          last_successful_test_at TEXT,
          last_test_summary_json TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO speech_services (
          id, short_name, backend_id, position, base_url, default_model_id, default_voice_id,
          timeout_seconds, retry_count, response_format, supplied_url_form, last_tested_at,
          last_successful_test_at, last_test_summary_json, created_at, updated_at
        ) SELECT 'speaches', 'speaches', 'speaches', 0, base_url, default_model_id, default_voice_id,
          timeout_seconds, retry_count, response_format, supplied_url_form, last_tested_at,
          last_successful_test_at, last_test_summary_json, created_at, updated_at
          FROM speech_backend_connection WHERE singleton_id = 1;
        DROP TABLE speech_backend_connection;
        ALTER TABLE speaker_mappings
          ADD COLUMN service_id TEXT REFERENCES speech_services(id) ON DELETE SET NULL;
        ALTER TABLE speaker_mappings ADD COLUMN delivery TEXT
          CHECK (delivery IS NULL OR length(delivery) BETWEEN 1 AND 500);
        UPDATE speaker_mappings SET service_id = 'speaches' WHERE voice_id IS NOT NULL;
      `);
    },
  },
]);

interface VersionRow {
  version: number;
}
interface MigrationResult {
  database: DatabaseLike;
  databasePath: string;
  databaseSchemaVersion: number;
  appliedVersions: number[];
  backupPath: string | null;
}

function validateMigrations(migrations: readonly Migration[]) {
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1)
      throw new Error("Migrations must be consecutive and start at version 1.");
  });
}

async function isExistingDatabase(path: string): Promise<boolean> {
  try {
    return (await stat(path)).size > 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function padVersion(version: number): string {
  return String(version).padStart(4, "0");
}

// SQLite creates `-wal`/`-shm` sidecars next to a WAL-mode database when a
// connection opens it (for example during a restore integrity check). A
// sidecar that happens to inherit a backup filename must never be reported
// as a backup.
function isBackupSidecar(fileName: string): boolean {
  return fileName.endsWith("-wal") || fileName.endsWith("-shm");
}

function backupFilename(
  databasePath: string,
  from: number,
  to: number,
  now: Date,
): string {
  const extension = extname(databasePath) || ".sqlite";
  const stem = basename(databasePath, extname(databasePath));
  const timestamp = now.toISOString().replace(/[:.]/gu, "-");
  return `${stem}-v${padVersion(from)}-to-v${padVersion(to)}-${timestamp}${extension}`;
}

async function latestBackup(databasePath: string): Promise<string | null> {
  const backupDirectory = join(dirname(databasePath), "backups");
  try {
    const stem = `${basename(databasePath, extname(databasePath))}-v`;
    const names = (await readdir(backupDirectory)).filter(
      (name) => name.startsWith(stem) && !isBackupSidecar(name),
    );
    if (names.length === 0) return null;
    const dated = await Promise.all(
      names.map(async (name) => {
        const path = join(backupDirectory, name);
        return { path, modifiedAt: (await stat(path)).mtimeMs };
      }),
    );
    dated.sort(
      (left, right) =>
        left.modifiedAt - right.modifiedAt ||
        left.path.localeCompare(right.path),
    );
    return dated.at(-1)!.path;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export interface BackupRecord {
  path: string;
  fileName: string;
  fromVersion: number;
  toVersion: number;
  createdAt: string;
  sizeBytes: number;
  kind: "migration" | "prerestore";
}

// Accepts both the current zero-padded filenames and unpadded legacy names.
// Pre-restore safety copies carry a `prerestore` marker immediately before the
// version pair; both their version fields are the schema version of the
// database that was set aside. Legacy (unmarked) names parse as migrations.
const BACKUP_FILE_PATTERN =
  /^(?<stem>.+?)-(?:(?<kind>prerestore)-)?v(?<from>\d+)-to-v(?<to>\d+)-(?<timestamp>.+)\.(?<extension>[^.]+)$/u;

export async function listBackups(
  databasePath: string,
): Promise<BackupRecord[]> {
  const backupDirectory = join(dirname(databasePath), "backups");
  let names: string[];
  try {
    names = await readdir(backupDirectory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const entries: Array<{ record: BackupRecord; mtimeMs: number }> = [];
  for (const fileName of names) {
    const match = BACKUP_FILE_PATTERN.exec(fileName);
    if (match?.groups === undefined) continue;
    if (isBackupSidecar(fileName)) continue;
    const path = join(backupDirectory, fileName);
    let stats;
    try {
      stats = await stat(path);
    } catch {
      continue;
    }
    if (!stats.isFile()) continue;
    entries.push({
      mtimeMs: stats.mtimeMs,
      record: {
        path,
        fileName,
        fromVersion: Number(match.groups.from),
        toVersion: Number(match.groups.to),
        createdAt: new Date(stats.mtimeMs).toISOString(),
        sizeBytes: stats.size,
        kind: match.groups.kind === "prerestore" ? "prerestore" : "migration",
      },
    });
  }
  return entries
    .sort(
      (left, right) =>
        right.mtimeMs - left.mtimeMs ||
        left.record.fileName.localeCompare(right.record.fileName),
    )
    .map(({ record }) => record);
}

/**
 * The persisted records carry bookkeeping extras (`fileName`, `toVersion`)
 * that are not part of the shared wire contract, so clients that parse
 * against the strict `PersistenceBackup` schema need this projection.
 */
export async function listPersistenceBackups(
  databasePath: string,
): Promise<PersistenceBackup[]> {
  const records = await listBackups(databasePath);
  return records.map(({ path, fromVersion, createdAt, sizeBytes, kind }) => ({
    path,
    fromVersion,
    createdAt,
    sizeBytes,
    kind,
  }));
}

export async function pruneBackups(
  databasePath: string,
  options?: { keepRecent?: number; protectPath?: string | null },
): Promise<{ removed: string[]; retained: string[] }> {
  const backups = await listBackups(databasePath); // newest first
  const migrations = backups.filter(({ kind }) => kind === "migration");
  const prerestores = backups.filter(({ kind }) => kind === "prerestore");

  const retain = new Set<string>();

  // Migration backups keep the existing rule: the most recent `keepRecent`,
  // plus the newest backup for each source schema version (a newest-first
  // walk means the first record seen for a `from` version is the one needed
  // for downgrade to that schema).
  for (const backup of migrations.slice(
    0,
    Math.max(0, options?.keepRecent ?? 3),
  )) {
    retain.add(resolve(backup.path));
  }
  for (const backup of migrations) {
    const isNewestForVersion =
      migrations.findIndex(
        ({ fromVersion }) => fromVersion === backup.fromVersion,
      ) ===
      migrations.findIndex(
        ({ path }) => resolve(path) === resolve(backup.path),
      );
    if (isNewestForVersion) retain.add(resolve(backup.path));
  }
  // Pre-restore safety copies are only useful briefly right after a restore:
  // keep the two most recent and let the rest rotate out.
  for (const backup of prerestores.slice(0, 2)) {
    retain.add(resolve(backup.path));
  }
  // An explicitly protected path is always a migration backup — pre-restore
  // copies are never protected targets.
  const protectedPath = options?.protectPath
    ? resolve(options.protectPath)
    : null;
  if (
    protectedPath !== null &&
    migrations.some(({ path }) => resolve(path) === protectedPath)
  ) {
    retain.add(protectedPath);
  }

  const removed: string[] = [];
  const retained: string[] = [];
  for (const backup of backups) {
    const key = resolve(backup.path);
    if (retain.has(key)) {
      retained.push(backup.path);
      continue;
    }
    await rm(backup.path, { force: true });
    removed.push(backup.path);
  }
  return { removed, retained };
}

export async function migrateDatabase(options: {
  Database: DatabaseConstructor;
  databasePath: string;
  now?: () => Date;
  migrations?: readonly Migration[];
  logger?: PersistenceLogger;
}): Promise<MigrationResult> {
  const migrations = options.migrations ?? STUDYNARRATOR_MIGRATIONS;
  validateMigrations(migrations);
  const targetVersion = migrations.at(-1)?.version ?? 0;
  if (
    options.migrations === undefined &&
    targetVersion !== DATABASE_SCHEMA_VERSION
  ) {
    throw new Error(
      "The migration registry does not match the shared database schema version.",
    );
  }

  await mkdir(dirname(options.databasePath), { recursive: true, mode: 0o700 });
  const existed = await isExistingDatabase(options.databasePath);
  const database = new options.Database(options.databasePath);
  database.pragma("foreign_keys = ON");
  database.pragma("journal_mode = WAL");
  database.pragma("busy_timeout = 5000");

  let currentVersion = 0;
  let backupPath: string | null = null;
  let failedMigration: { version: number; name: string } | null = null;
  const readFailedMigration = (): typeof failedMigration => failedMigration;
  const appliedVersions: number[] = [];

  try {
    const table = database
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
      )
      .get();
    if (table) {
      const row = database
        .prepare(
          "SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations",
        )
        .get() as VersionRow;
      currentVersion = Number(row.version);
    }
    if (currentVersion > targetVersion)
      throw new SchemaTooNewError(
        options.databasePath,
        currentVersion,
        targetVersion,
        await listBackups(options.databasePath),
      );

    if (existed && currentVersion < targetVersion) {
      const backupDirectory = join(dirname(options.databasePath), "backups");
      await mkdir(backupDirectory, { recursive: true, mode: 0o700 });
      backupPath = join(
        backupDirectory,
        backupFilename(
          options.databasePath,
          currentVersion,
          targetVersion,
          (options.now ?? (() => new Date()))(),
        ),
      );
      await database.backup(backupPath);
      await chmod(backupPath, 0o600);
      options.logger?.info(
        {
          event: "database-migration-backup-created",
          backupPath,
          fromDatabaseSchemaVersion: currentVersion,
          toDatabaseSchemaVersion: targetVersion,
        },
        "Database migration backup created",
      );
    }

    for (const migration of migrations) {
      if (migration.version <= currentVersion) continue;
      database.exec("BEGIN IMMEDIATE;");
      try {
        migration.up(database);
        database
          .prepare(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
          )
          .run(
            migration.version,
            (options.now ?? (() => new Date()))().toISOString(),
          );
        database.pragma(`user_version = ${String(migration.version)}`);
        database.exec("COMMIT;");
        currentVersion = migration.version;
        appliedVersions.push(migration.version);
      } catch (error) {
        try {
          database.exec("ROLLBACK;");
        } catch {
          /* transaction did not start */
        }
        failedMigration = { version: migration.version, name: migration.name };
        throw error;
      }
      options.logger?.info(
        {
          event: "database-migration-applied",
          migrationVersion: migration.version,
          migrationName: migration.name,
        },
        "Database migration applied",
      );
    }
    await chmod(options.databasePath, 0o600);
    try {
      const pruneResult = await pruneBackups(options.databasePath, {
        protectPath: backupPath,
      });
      options.logger?.info(
        {
          event: "database-backups-pruned",
          removedCount: pruneResult.removed.length,
          retainedCount: pruneResult.retained.length,
          removedPaths: pruneResult.removed,
          retainedPaths: pruneResult.retained,
        },
        "Database backups pruned",
      );
    } catch (error) {
      // Pruning is best effort and must never prevent the application from opening.
      options.logger?.warn(
        {
          event: "database-backup-prune-failed",
          err: error,
          protectedBackupPath: backupPath,
        },
        "Database backup pruning failed",
      );
    }
    backupPath ??= await latestBackup(options.databasePath);
    return {
      database,
      databasePath: options.databasePath,
      databaseSchemaVersion: currentVersion,
      appliedVersions,
      backupPath,
    };
  } catch (error) {
    database.close();
    if (error instanceof SchemaTooNewError) throw error;
    const failedMigrationInfo = readFailedMigration();
    const detail =
      failedMigrationInfo === null
        ? ""
        : ` The failure occurred while applying migration ${String(failedMigrationInfo.version)} (${failedMigrationInfo.name}).`;
    throw new MigrationFailureError(
      `StudyNarrator AI could not migrate its database. The previous data remains recoverable from the protected backup.${detail}`,
      options.databasePath,
      backupPath,
      currentVersion,
      failedMigrationInfo,
      { cause: error },
    );
  }
}
