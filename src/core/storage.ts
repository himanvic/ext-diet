import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { CURRENT_SCHEMA_VERSION, type StoredExtensionRecord, type UsageDatabase } from './types';

const DB_FILENAME = 'usage-db.json';
const DEFAULT_FLUSH_DELAY_MS = 60_000;
const RENAME_RETRY_DELAYS_MS = [50, 150, 400];
const RETRY_WRITE_DELAY_MS = 15_000;
const MAX_STORED_WORKSPACES = 50;

export interface MergeDeltas {
  sessions?: number;
  reclaimedBytes?: number;
  reclaimedCount?: number;
  activations?: ReadonlyMap<string, number>;
}

export type StorageErrorLogger = (message: string, err?: unknown) => void;

function createEmptyDatabase(now: number = Date.now()): UsageDatabase {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    trackingStartedAt: now,
    totalSessions: 0,
    reclaimedBytes: 0,
    reclaimedCount: 0,
    extensions: {},
  };
}

function finiteNonNegativeInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : fallback;
}

function finiteNonNegativeNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function mergeExtensionRecord(
  disk: StoredExtensionRecord,
  local: StoredExtensionRecord,
  activationDelta: number = 0,
): StoredExtensionRecord {
  const workspaces = Array.from(new Set([...disk.workspaces, ...local.workspaces])).slice(
    0,
    MAX_STORED_WORKSPACES,
  );

  const lastActivatedAt =
    disk.lastActivatedAt === null
      ? local.lastActivatedAt
      : local.lastActivatedAt === null
        ? disk.lastActivatedAt
        : Math.max(disk.lastActivatedAt, local.lastActivatedAt);

  const useLocalPin = local.pinnedUpdatedAt >= disk.pinnedUpdatedAt;
  const useLocalDiskInfo =
    local.diskScannedVersion !== '' &&
    (disk.diskScannedVersion === '' || local.diskBytes >= disk.diskBytes || local.version !== disk.version);

  const missingSinceAt =
    disk.missingSinceAt === null || local.missingSinceAt === null
      ? null
      : Math.min(disk.missingSinceAt, local.missingSinceAt);

  return {
    displayName: local.displayName || disk.displayName,
    version: local.version || disk.version,
    kind: local.kind,
    isEager: local.isEager,
    firstSeenAt: Math.min(disk.firstSeenAt, local.firstSeenAt),
    lastActivatedAt,
    activationCount: Math.max(disk.activationCount + activationDelta, local.activationCount),
    workspaces,
    diskBytes: useLocalDiskInfo ? local.diskBytes : disk.diskBytes,
    diskScannedVersion: useLocalDiskInfo ? local.diskScannedVersion : disk.diskScannedVersion,
    pinned: useLocalPin ? local.pinned : disk.pinned,
    pinnedUpdatedAt: Math.max(disk.pinnedUpdatedAt, local.pinnedUpdatedAt),
    missingSinceAt,
  };
}

/**
 * Deterministically merges an on-disk database snapshot with an in-memory
 * snapshot so concurrent VS Code windows never overwrite each other's updates.
 */
export function mergeDatabases(
  disk: UsageDatabase,
  local: UsageDatabase,
  deltas: MergeDeltas = {},
): UsageDatabase {
  const mergedExtensions: Record<string, StoredExtensionRecord> = {};
  const allKeys = new Set<string>([
    ...Object.keys(disk.extensions).map((k) => k.toLowerCase()),
    ...Object.keys(local.extensions).map((k) => k.toLowerCase()),
  ]);

  const diskLower: Record<string, StoredExtensionRecord> = {};
  for (const [k, v] of Object.entries(disk.extensions)) {
    const lk = k.toLowerCase();
    diskLower[lk] = diskLower[lk] ? mergeExtensionRecord(diskLower[lk], v) : v;
  }

  const localLower: Record<string, StoredExtensionRecord> = {};
  for (const [k, v] of Object.entries(local.extensions)) {
    const lk = k.toLowerCase();
    localLower[lk] = localLower[lk] ? mergeExtensionRecord(localLower[lk], v) : v;
  }

  for (const key of allKeys) {
    const dRec = diskLower[key];
    const lRec = localLower[key];
    if (dRec && lRec) {
      const actDelta = deltas.activations?.get(key) ?? 0;
      mergedExtensions[key] = mergeExtensionRecord(dRec, lRec, actDelta);
    } else if (lRec) {
      mergedExtensions[key] = { ...lRec };
    } else if (dRec) {
      mergedExtensions[key] = { ...dRec };
    }
  }

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    trackingStartedAt: Math.min(disk.trackingStartedAt, local.trackingStartedAt),
    totalSessions: Math.max(disk.totalSessions + (deltas.sessions ?? 0), local.totalSessions),
    reclaimedBytes: Math.max(
      disk.reclaimedBytes + (deltas.reclaimedBytes ?? 0),
      local.reclaimedBytes,
    ),
    reclaimedCount: Math.max(
      disk.reclaimedCount + (deltas.reclaimedCount ?? 0),
      local.reclaimedCount,
    ),
    extensions: mergedExtensions,
  };
}

function parseAndMigrate(raw: unknown, now: number): UsageDatabase | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }

  const obj = raw as Record<string, unknown>;
  if (!obj.extensions || typeof obj.extensions !== 'object' || Array.isArray(obj.extensions)) {
    return null;
  }

  const trackingStartedAt = finiteNonNegativeNumber(obj.trackingStartedAt, now);
  const totalSessions = finiteNonNegativeInt(obj.totalSessions, 0);
  const reclaimedBytes = finiteNonNegativeInt(obj.reclaimedBytes, 0);
  const reclaimedCount = finiteNonNegativeInt(obj.reclaimedCount, 0);

  const cleanExtensions: Record<string, StoredExtensionRecord> = {};
  for (const [rawId, value] of Object.entries(obj.extensions as Record<string, unknown>)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      continue;
    }
    const id = rawId.toLowerCase();
    const r = value as Record<string, unknown>;
    const kind = r.kind === 'code' || r.kind === 'theme' || r.kind === 'declarative' ? r.kind : 'code';

    const record: StoredExtensionRecord = {
      displayName: typeof r.displayName === 'string' ? r.displayName : rawId,
      version: typeof r.version === 'string' ? r.version : '0.0.0',
      kind,
      isEager: Boolean(r.isEager),
      firstSeenAt: finiteNonNegativeNumber(r.firstSeenAt, now),
      lastActivatedAt:
        typeof r.lastActivatedAt === 'number' && Number.isFinite(r.lastActivatedAt) && r.lastActivatedAt >= 0
          ? r.lastActivatedAt
          : null,
      activationCount: finiteNonNegativeInt(r.activationCount, 0),
      workspaces: Array.isArray(r.workspaces)
        ? r.workspaces.filter((w): w is string => typeof w === 'string').slice(0, MAX_STORED_WORKSPACES)
        : [],
      diskBytes: finiteNonNegativeNumber(r.diskBytes, 0),
      diskScannedVersion: typeof r.diskScannedVersion === 'string' ? r.diskScannedVersion : '',
      pinned: Boolean(r.pinned),
      pinnedUpdatedAt: finiteNonNegativeInt(r.pinnedUpdatedAt, 0),
      missingSinceAt:
        typeof r.missingSinceAt === 'number' && Number.isFinite(r.missingSinceAt) && r.missingSinceAt >= 0
          ? r.missingSinceAt
          : null,
    };

    cleanExtensions[id] = cleanExtensions[id]
      ? mergeExtensionRecord(cleanExtensions[id], record)
      : record;
  }

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    trackingStartedAt,
    totalSessions,
    reclaimedBytes,
    reclaimedCount,
    extensions: cleanExtensions,
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class UsageStorage {
  private readonly dbPath: string;
  private readonly flushDelayMs: number;
  private readonly logger?: StorageErrorLogger;

  private db: UsageDatabase;
  private dirty = false;
  private disposed = false;
  private lastLoadedMtimeMs: number | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  // Track deltas applied in this window so cross-window merges never lose increments.
  private pendingSessionDelta = 0;
  private pendingReclaimedBytesDelta = 0;
  private pendingReclaimedCountDelta = 0;
  private pendingActivationDeltas = new Map<string, number>();

  constructor(
    private readonly storageDir: string,
    flushDelayMs: number = DEFAULT_FLUSH_DELAY_MS,
    logger?: StorageErrorLogger,
  ) {
    this.dbPath = path.join(storageDir, DB_FILENAME);
    this.flushDelayMs = flushDelayMs;
    this.logger = logger;
    this.db = createEmptyDatabase();
  }

  getData(): UsageDatabase {
    return this.db;
  }

  recordSessionIncrement(): void {
    this.db.totalSessions += 1;
    this.pendingSessionDelta += 1;
    this.markDirty();
  }

  recordReclaimed(bytes: number): void {
    const safeBytes = Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes) : 0;
    this.db.reclaimedBytes += safeBytes;
    this.db.reclaimedCount += 1;
    this.pendingReclaimedBytesDelta += safeBytes;
    this.pendingReclaimedCountDelta += 1;
    this.markDirty();
  }

  recordActivationIncrement(extensionKey: string): void {
    const key = extensionKey.toLowerCase();
    const record = this.db.extensions[key];
    if (!record) {
      return;
    }
    record.activationCount += 1;
    this.pendingActivationDeltas.set(key, (this.pendingActivationDeltas.get(key) ?? 0) + 1);
    this.markDirty();
  }

  async load(): Promise<UsageDatabase> {
    await fs.mkdir(this.storageDir, { recursive: true });

    let content: string;
    try {
      const stat = await fs.stat(this.dbPath);
      this.lastLoadedMtimeMs = stat.mtimeMs;
      content = await fs.readFile(this.dbPath, 'utf8');
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      this.lastLoadedMtimeMs = null;
      if (code === 'ENOENT') {
        this.db = createEmptyDatabase();
        this.markDirty();
        return this.db;
      }
      this.logger?.('Failed to read usage database; starting with empty in-memory state.', err);
      this.db = createEmptyDatabase();
      return this.db;
    }

    try {
      const parsed: unknown = JSON.parse(content);
      const migrated = parseAndMigrate(parsed, Date.now());
      if (migrated) {
        this.db = migrated;
        return this.db;
      }
    } catch {
      // Fall through to corrupt-file quarantine below.
    }

    await this.quarantineCorruptFile();
    this.lastLoadedMtimeMs = null;
    this.db = createEmptyDatabase();
    this.markDirty();
    return this.db;
  }

  markDirty(): void {
    this.dirty = true;
    if (this.flushTimer !== null || this.disposed) {
      return;
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flushNow();
    }, this.flushDelayMs);
  }

  async flushNow(): Promise<void> {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    if (!this.dirty) {
      return this.writeQueue;
    }

    this.dirty = false;
    const deltasSnapshot: MergeDeltas = {
      sessions: this.pendingSessionDelta,
      reclaimedBytes: this.pendingReclaimedBytesDelta,
      reclaimedCount: this.pendingReclaimedCountDelta,
      activations: new Map(this.pendingActivationDeltas),
    };
    this.pendingSessionDelta = 0;
    this.pendingReclaimedBytesDelta = 0;
    this.pendingReclaimedCountDelta = 0;
    this.pendingActivationDeltas.clear();

    this.writeQueue = this.writeQueue
      .catch(() => undefined)
      .then(() => this.mergeAndAtomicWrite(deltasSnapshot));

    return this.writeQueue;
  }

  dispose(): void {
    this.disposed = true;
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private async mergeAndAtomicWrite(deltas: MergeDeltas): Promise<void> {
    try {
      await fs.mkdir(this.storageDir, { recursive: true });

      // Detect external writes from another open VS Code window and merge cleanly.
      try {
        const stat = await fs.stat(this.dbPath);
        if (this.lastLoadedMtimeMs !== null && stat.mtimeMs !== this.lastLoadedMtimeMs) {
          const diskRaw = await fs.readFile(this.dbPath, 'utf8');
          const diskParsed = parseAndMigrate(JSON.parse(diskRaw), Date.now());
          if (diskParsed) {
            this.db = mergeDatabases(diskParsed, this.db, deltas);
          }
        }
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'ENOENT') {
          this.logger?.('Could not check external DB modification before flush.', err);
        }
      }

      const payload = JSON.stringify(this.db, null, 2);
      const tempPath = path.join(
        this.storageDir,
        `${DB_FILENAME}.${process.pid}.${Date.now()}.tmp`,
      );

      try {
        await fs.writeFile(tempPath, payload, 'utf8');
        await this.renameWithRetry(tempPath, this.dbPath);
        const stat = await fs.stat(this.dbPath).catch(() => null);
        if (stat) {
          this.lastLoadedMtimeMs = stat.mtimeMs;
        }
      } catch (err: unknown) {
        await fs.unlink(tempPath).catch(() => undefined);
        throw err;
      }
    } catch (err: unknown) {
      // Restore dirty state & pending deltas and retry automatically.
      this.dirty = true;
      this.pendingSessionDelta += deltas.sessions ?? 0;
      this.pendingReclaimedBytesDelta += deltas.reclaimedBytes ?? 0;
      this.pendingReclaimedCountDelta += deltas.reclaimedCount ?? 0;
      if (deltas.activations) {
        for (const [key, count] of deltas.activations.entries()) {
          this.pendingActivationDeltas.set(key, (this.pendingActivationDeltas.get(key) ?? 0) + count);
        }
      }
      this.logger?.('Failed to flush usage database; will retry.', err);
      this.scheduleRetry();
    }
  }

  private scheduleRetry(): void {
    if (this.disposed || this.flushTimer !== null) {
      return;
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flushNow();
    }, RETRY_WRITE_DELAY_MS);
  }

  private async renameWithRetry(src: string, dest: string): Promise<void> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= RENAME_RETRY_DELAYS_MS.length; attempt += 1) {
      try {
        await fs.rename(src, dest);
        return;
      } catch (err: unknown) {
        lastError = err;
        const code = (err as NodeJS.ErrnoException)?.code;
        if (
          (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') &&
          attempt < RENAME_RETRY_DELAYS_MS.length
        ) {
          await delay(RENAME_RETRY_DELAYS_MS[attempt]);
          continue;
        }
        throw err;
      }
    }
    throw lastError;
  }

  private async quarantineCorruptFile(): Promise<void> {
    const backupPath = path.join(this.storageDir, `usage-db.corrupt.${Date.now()}.json`);
    await fs.rename(this.dbPath, backupPath).catch(() => undefined);
  }
}
