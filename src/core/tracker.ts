import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  buildDependentsMap,
  classifyExtension,
  evaluateDormancy,
  isAuditableExtension,
  resolveDisplayName,
} from './classifier';
import { computeDirectorySize, mapWithConcurrency } from './diskScanner';
import { computeClutterHints, computeDietScore, matchesLens } from './profiler';
import { UsageStorage } from './storage';
import type {
  ActiveThemeConfig,
  AuditedExtension,
  AuditSummary,
  ExtDietSettings,
  ExtensionManifest,
  ExtensionSnapshot,
  FilterLens,
  SortMode,
} from './types';

const INITIAL_DELAY_MS = 15_000;
const DOC_OPEN_DEBOUNCE_MS = 10_000;
const FOCUS_COOLDOWN_MS = 60_000;
const POLL_INTERVAL_MS = 5 * 60 * 1000;
const ACTIVE_TIMESTAMP_THROTTLE_MS = 6 * 60 * 60 * 1000; // 6 hours
const DISK_SCAN_CONCURRENCY = 5;
const MAX_STORED_WORKSPACES = 50;
const MS_PER_DAY = 86_400_000;

function hashWorkspaceUri(uri: string, salt: string): string {
  return crypto
    .createHash('sha256')
    .update(`${salt}:${uri}`)
    .digest('hex')
    .slice(0, 8);
}

/**
 * Checks whether an extension folder still exists inside the editor's user
 * extensions directory so workspace-disabled extensions are never mistaken for
 * uninstalled ones. Returns `null` if the directory cannot be inspected safely.
 */
async function readInstalledFolderNames(
  snapshots: readonly ExtensionSnapshot[],
): Promise<string[] | null> {
  if (snapshots.length === 0) {
    return null;
  }
  const roots = new Set<string>();
  for (const snap of snapshots) {
    if (snap.extensionPath) {
      roots.add(path.dirname(snap.extensionPath));
    }
  }
  if (roots.size === 0) {
    return null;
  }

  const names: string[] = [];
  for (const root of roots) {
    try {
      const entries = await fs.readdir(root);
      for (const entry of entries) {
        names.push(entry.toLowerCase());
      }
    } catch {
      return null;
    }
  }
  return names;
}

function isExtensionPresentOnDisk(extKey: string, folderNames: readonly string[]): boolean {
  const lowerKey = extKey.toLowerCase();
  const prefix = `${lowerKey}-`;
  return folderNames.some((name) => name === lowerKey || name.startsWith(prefix));
}

export class ExtensionTracker implements vscode.Disposable {
  private readonly storage: UsageStorage;
  private readonly output: vscode.OutputChannel;
  private readonly ownsOutput: boolean;
  private readonly workspaceHashSalt: string;
  private readonly onDidUpdateEmitter = new vscode.EventEmitter<AuditSummary>();
  readonly onDidUpdate = this.onDidUpdateEmitter.event;

  private readonly disposables: vscode.Disposable[] = [];
  private readonly activatedThisSession = new Set<string>();

  private initialTimer: ReturnType<typeof setTimeout> | null = null;
  private docDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pollInterval: ReturnType<typeof setInterval> | null = null;

  private initialized = false;
  private disposed = false;
  private lastScanCompletedAt = 0;
  private scanInFlight: Promise<AuditSummary> | null = null;
  private latestSummary: AuditSummary | null = null;
  private activeLens: FilterLens = 'all';

  constructor(
    storageDir: string,
    options?: { workspaceHashSalt?: string; outputChannel?: vscode.OutputChannel },
  ) {
    this.workspaceHashSalt = options?.workspaceHashSalt ?? '';
    if (options?.outputChannel) {
      this.output = options.outputChannel;
      this.ownsOutput = false;
    } else {
      this.output = vscode.window.createOutputChannel('ExtDiet');
      this.ownsOutput = true;
    }
    this.storage = new UsageStorage(storageDir, undefined, (msg, err) => {
      this.logError(msg, err);
    });
  }

  logError(message: string, err?: unknown): void {
    const detail = err instanceof Error ? err.message : err ? String(err) : '';
    const line = detail ? `[${new Date().toISOString()}] ${message} (${detail})` : `[${new Date().toISOString()}] ${message}`;
    this.output.appendLine(line);
  }

  start(): void {
    this.initialTimer = setTimeout(() => {
      this.initialTimer = null;
      this.safeScan('initial-delayed-scan');
    }, INITIAL_DELAY_MS);

    this.disposables.push(
      vscode.workspace.onDidOpenTextDocument(() => {
        if (!this.initialized || this.disposed) {
          return;
        }
        if (this.docDebounceTimer !== null) {
          clearTimeout(this.docDebounceTimer);
        }
        this.docDebounceTimer = setTimeout(() => {
          this.docDebounceTimer = null;
          this.safeScan('document-open');
        }, DOC_OPEN_DEBOUNCE_MS);
      }),
    );

    this.disposables.push(
      vscode.window.onDidChangeWindowState((state) => {
        if (!state.focused || !this.initialized || this.disposed) {
          return;
        }
        if (Date.now() - this.lastScanCompletedAt < FOCUS_COOLDOWN_MS) {
          return;
        }
        this.safeScan('window-focus');
      }),
    );

    this.disposables.push(
      vscode.extensions.onDidChange(() => {
        if (this.initialized && !this.disposed) {
          this.safeScan('extensions-changed');
        }
      }),
    );

    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (
          event.affectsConfiguration('extDiet') ||
          event.affectsConfiguration('workbench.colorTheme') ||
          event.affectsConfiguration('workbench.iconTheme') ||
          event.affectsConfiguration('workbench.productIconTheme')
        ) {
          if (this.initialized && !this.disposed) {
            this.safeScan('configuration-changed');
          }
        }
      }),
    );

    this.pollInterval = setInterval(() => {
      if (this.initialized && !this.disposed) {
        this.safeScan('periodic-poll');
      }
    }, POLL_INTERVAL_MS);
  }

  getSettings(): ExtDietSettings {
    const config = vscode.workspace.getConfiguration('extDiet');
    const rawDays = config.get<number>('dormantDays', 30);
    const rawSort = config.get<string>('sortBy', 'lastUsed');
    const rawThreshold = config.get<number>('statusBarThreshold', 1);

    return {
      dormantDays: Number.isFinite(rawDays) && rawDays >= 1 ? Math.floor(rawDays) : 30,
      sortBy: rawSort === 'diskSize' ? 'diskSize' : 'lastUsed',
      showStatusBar: config.get<boolean>('showStatusBar', true),
      statusBarThreshold: Number.isFinite(rawThreshold) && rawThreshold >= 1 ? Math.floor(rawThreshold) : 1,
      showActivityBadge: config.get<boolean>('showActivityBadge', true),
    };
  }

  getLatestSummary(): AuditSummary | null {
    return this.latestSummary;
  }

  getActiveLens(): FilterLens {
    return this.activeLens;
  }

  async setLens(lens: FilterLens): Promise<void> {
    this.activeLens = lens;
    if (this.initialized) {
      await this.scan();
    }
  }

  async ensureInitializedAndScan(): Promise<AuditSummary> {
    if (this.initialTimer !== null) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    return this.scan();
  }

  /**
   * Ensures the persisted database is loaded first, clears cached
   * `diskScannedVersion` entries, and forces a fresh bounded-parallel disk scan.
   */
  async forceRescanDiskSizes(): Promise<AuditSummary> {
    if (this.initialTimer !== null) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    await this.ensureInitializedAndScan();

    const db = this.storage.getData();
    for (const record of Object.values(db.extensions)) {
      record.diskScannedVersion = '';
    }
    this.storage.markDirty();
    const summary = await this.scan();
    await this.storage.flushNow();
    return summary;
  }

  async scan(): Promise<AuditSummary> {
    if (this.scanInFlight) {
      return this.scanInFlight;
    }

    this.scanInFlight = this.executeScan().finally(() => {
      this.scanInFlight = null;
    });

    return this.scanInFlight;
  }

  async setPinned(extensionId: string, pinned: boolean): Promise<void> {
    await this.setPinnedBatch([extensionId], pinned);
  }

  async setPinnedBatch(extensionIds: string[], pinned: boolean): Promise<number> {
    if (!this.initialized) {
      await this.ensureInitializedAndScan();
    }
    const db = this.storage.getData();
    const now = Date.now();
    let changed = 0;
    for (const id of extensionIds) {
      const record = db.extensions[id.toLowerCase()];
      if (record && record.pinned !== pinned) {
        record.pinned = pinned;
        record.pinnedUpdatedAt = now;
        changed += 1;
      }
    }
    if (changed > 0) {
      this.storage.markDirty();
      await this.scan();
    }
    return changed;
  }

  /**
   * Records an explicit uninstall triggered by ExtDiet so reclaimed bytes
   * update immediately even before the next filesystem check.
   */
  async recordExplicitUninstall(extensionId: string, knownBytes: number): Promise<void> {
    if (!this.initialized) {
      await this.ensureInitializedAndScan();
    }
    const key = extensionId.toLowerCase();
    const db = this.storage.getData();
    const existing = db.extensions[key];
    const bytes = existing && existing.diskBytes > 0 ? existing.diskBytes : knownBytes;
    if (existing) {
      delete db.extensions[key];
    }
    this.activatedThisSession.delete(key);
    this.storage.recordReclaimed(bytes);
    await this.storage.flushNow();
    await this.scan();
  }

  async toggleSortMode(): Promise<SortMode> {
    const current = this.getSettings().sortBy;
    const nextMode: SortMode = current === 'lastUsed' ? 'diskSize' : 'lastUsed';
    await vscode.workspace
      .getConfiguration('extDiet')
      .update('sortBy', nextMode, vscode.ConfigurationTarget.Global);
    if (this.initialized) {
      await this.scan();
    }
    return nextMode;
  }

  async disposeAndFlush(): Promise<void> {
    this.dispose();
    await this.storage.flushNow();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    if (this.initialTimer !== null) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.docDebounceTimer !== null) {
      clearTimeout(this.docDebounceTimer);
      this.docDebounceTimer = null;
    }
    if (this.pollInterval !== null) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
    this.storage.dispose();
    this.onDidUpdateEmitter.dispose();
    if (this.ownsOutput) {
      this.output.dispose();
    }
  }

  private safeScan(reason: string): void {
    void this.scan().catch((err: unknown) => {
      this.logError(`Scan failed (${reason})`, err);
    });
  }

  private async executeScan(): Promise<AuditSummary> {
    if (!this.initialized) {
      await this.storage.load();
      this.storage.recordSessionIncrement();
      this.initialized = true;
    }

    const now = Date.now();
    const db = this.storage.getData();

    if (now < db.trackingStartedAt - MS_PER_DAY) {
      this.logError(
        `System clock appears earlier than tracking start (${new Date(now).toISOString()} < ${new Date(db.trackingStartedAt).toISOString()}); dormancy checks clamped safely.`,
      );
    }

    const settings = this.getSettings();
    const activeThemes = this.readActiveThemes();
    const workspaceHashes = this.getCurrentWorkspaceHashes();

    const snapshots: ExtensionSnapshot[] = vscode.extensions.all
      .map((ext) => ({
        id: ext.id,
        extensionPath: ext.extensionPath,
        isActive: ext.isActive,
        packageJSON: (ext.packageJSON ?? {}) as ExtensionManifest,
      }))
      .filter(isAuditableExtension);

    const dependentsMap = buildDependentsMap(snapshots);
    const installedKeys = new Set<string>();
    const pendingDiskScans: Array<{ key: string; version: string; extensionPath: string }> = [];
    let mutated = false;

    const classifiedEntries = snapshots.map((ext) => {
      const key = ext.id.toLowerCase();
      installedKeys.add(key);
      const classification = classifyExtension(ext.packageJSON, activeThemes, ext.id);
      const displayName = resolveDisplayName(ext.id, ext.packageJSON);
      const version = typeof ext.packageJSON.version === 'string' ? ext.packageJSON.version : '0.0.0';

      let record = db.extensions[key];
      if (!record) {
        record = {
          displayName,
          version,
          kind: classification.kind,
          isEager: classification.isEager,
          firstSeenAt: now,
          lastActivatedAt: null,
          activationCount: 0,
          workspaces: [],
          diskBytes: 0,
          diskScannedVersion: '',
          pinned: false,
          pinnedUpdatedAt: 0,
          missingSinceAt: null,
        };
        db.extensions[key] = record;
        mutated = true;
      }

      if (record.missingSinceAt !== null) {
        record.missingSinceAt = null;
        mutated = true;
      }

      if (
        record.displayName !== displayName ||
        record.version !== version ||
        record.kind !== classification.kind ||
        record.isEager !== classification.isEager
      ) {
        record.displayName = displayName;
        record.version = version;
        record.kind = classification.kind;
        record.isEager = classification.isEager;
        mutated = true;
      }

      if (ext.isActive && classification.kind === 'code') {
        const isFirstActivationThisSession = !this.activatedThisSession.has(key);
        if (isFirstActivationThisSession) {
          this.activatedThisSession.add(key);
          this.storage.recordActivationIncrement(key);
          record.lastActivatedAt = now;
          mutated = true;
        } else if (
          record.lastActivatedAt === null ||
          now - record.lastActivatedAt >= ACTIVE_TIMESTAMP_THROTTLE_MS
        ) {
          record.lastActivatedAt = now;
          mutated = true;
        }

        for (const hash of workspaceHashes) {
          if (!record.workspaces.includes(hash) && record.workspaces.length < MAX_STORED_WORKSPACES) {
            record.workspaces.push(hash);
            mutated = true;
          }
        }
      }

      if (record.diskScannedVersion !== version) {
        pendingDiskScans.push({ key, version, extensionPath: ext.extensionPath });
      }

      return { ext, key, classification, displayName, version, record };
    });

    if (pendingDiskScans.length > 0) {
      const scanned = await mapWithConcurrency(
        pendingDiskScans,
        DISK_SCAN_CONCURRENCY,
        async (item) => ({
          key: item.key,
          version: item.version,
          result: await computeDirectorySize(item.extensionPath),
        }),
      );
      for (const entry of scanned) {
        const record = db.extensions[entry.key];
        if (!record) {
          continue;
        }
        if (!entry.result.hadErrors) {
          record.diskBytes = entry.result.bytes;
          record.diskScannedVersion = entry.version;
          mutated = true;
        } else if (entry.result.bytes > 0 && (record.diskBytes === 0 || entry.result.bytes > record.diskBytes)) {
          record.diskBytes = entry.result.bytes;
          mutated = true;
        }
      }
    }

    const audited: AuditedExtension[] = classifiedEntries.map(
      ({ ext, key, classification, displayName, version, record }) => {
        const isActiveNow = ext.isActive || this.activatedThisSession.has(key);
        const { daysTracked, daysSinceLastUse, isDormant } = evaluateDormancy({
          kind: classification.kind,
          isEager: classification.isEager,
          pinned: record.pinned,
          isActiveNow,
          firstSeenAt: record.firstSeenAt,
          lastActivatedAt: record.lastActivatedAt,
          now,
          dormantDays: settings.dormantDays,
        });

        return {
          id: ext.id,
          extensionPath: ext.extensionPath,
          displayName,
          version,
          kind: classification.kind,
          isEager: classification.isEager,
          eagerTier: classification.eagerTier,
          eagerReasons: classification.eagerReasons,
          isActiveNow,
          themeActive: classification.themeActive,
          declarativeLabel: classification.declarativeLabel,
          firstSeenAt: record.firstSeenAt,
          lastActivatedAt: record.lastActivatedAt,
          activationCount: record.activationCount,
          workspacesCount: record.workspaces.length,
          diskBytes: record.diskBytes,
          pinned: record.pinned,
          daysTracked,
          daysSinceLastUse,
          isDormant,
          dependents: dependentsMap.get(key) ?? [],
        };
      },
    );

    // Confirm whether missing records were genuinely uninstalled or merely disabled in this workspace.
    const missingKeys = Object.keys(db.extensions).filter((k) => !installedKeys.has(k.toLowerCase()));
    if (missingKeys.length > 0) {
      const folderNames = await readInstalledFolderNames(snapshots);
      for (const storedKey of missingKeys) {
        const record = db.extensions[storedKey];
        if (!record) {
          continue;
        }
        if (folderNames === null || isExtensionPresentOnDisk(storedKey, folderNames)) {
          // Folder still exists (likely workspace-disabled) or directory unreadable — preserve history!
          if (record.missingSinceAt === null) {
            record.missingSinceAt = now;
            mutated = true;
          }
          continue;
        }
        // Folder is truly gone from disk — record reclaimed space and clean up history.
        this.storage.recordReclaimed(record.diskBytes);
        delete db.extensions[storedKey];
        this.activatedThisSession.delete(storedKey);
        mutated = true;
      }
    }

    if (mutated) {
      this.storage.markDirty();
    }

    this.lastScanCompletedAt = Date.now();
    const summary = this.buildSummary(
      audited,
      snapshots,
      now,
      db.trackingStartedAt,
      db.totalSessions,
      db.reclaimedBytes,
      db.reclaimedCount,
      settings.dormantDays,
      settings.sortBy,
      this.activeLens,
    );
    this.latestSummary = summary;
    if (!this.disposed) {
      this.onDidUpdateEmitter.fire(summary);
    }
    return summary;
  }

  private buildSummary(
    all: AuditedExtension[],
    snapshots: ExtensionSnapshot[],
    snapshotAt: number,
    trackingStartedAt: number,
    totalSessions: number,
    reclaimedBytes: number,
    reclaimedCount: number,
    dormantDaysSetting: number,
    sortBy: SortMode,
    activeLens: FilterLens,
  ): AuditSummary {
    const compare = (a: AuditedExtension, b: AuditedExtension): number => {
      if (sortBy === 'diskSize') {
        return b.diskBytes - a.diskBytes || a.displayName.localeCompare(b.displayName);
      }
      const aTime = a.lastActivatedAt ?? -1;
      const bTime = b.lastActivatedAt ?? -1;
      return aTime - bTime || b.diskBytes - a.diskBytes;
    };

    const visible = all.filter((e) => matchesLens(e, activeLens));

    const dormant = visible.filter((e) => e.isDormant).sort(compare);

    const eager = visible
      .filter((e) => e.kind === 'code' && e.isEager)
      .sort((a, b) => {
        const tierRank = (e: AuditedExtension) => (e.eagerTier === 'startup' ? 0 : 1);
        return tierRank(a) - tierRank(b) || compare(a, b);
      });

    const heavyweight = [...visible].sort(
      (a, b) => b.diskBytes - a.diskBytes || a.displayName.localeCompare(b.displayName),
    );

    const idle = visible
      .filter((e) => e.kind === 'code' && !e.isEager && !e.pinned && !e.isDormant && !e.isActiveNow)
      .sort(compare);

    const active = visible
      .filter((e) => e.kind === 'code' && !e.isEager && e.isActiveNow)
      .sort((a, b) => b.diskBytes - a.diskBytes || a.displayName.localeCompare(b.displayName));

    const declarative = visible
      .filter((e) => e.kind === 'theme' || e.kind === 'declarative')
      .sort((a, b) => {
        const rank = (e: AuditedExtension): number => {
          if (e.kind === 'theme' && !e.themeActive) {
            return 0;
          }
          if (e.kind === 'theme' && e.themeActive) {
            return 1;
          }
          return 2;
        };
        return rank(a) - rank(b) || b.diskBytes - a.diskBytes;
      });

    const pinned = visible
      .filter((e) => e.pinned)
      .sort((a, b) => b.diskBytes - a.diskBytes || a.displayName.localeCompare(b.displayName));

    const totalDiskBytes = all.reduce((sum, e) => sum + e.diskBytes, 0);
    const maxExtensionBytes = all.reduce((max, e) => Math.max(max, e.diskBytes), 0);
    const dormantBytes = all.filter((e) => e.isDormant).reduce((sum, e) => sum + e.diskBytes, 0);
    const dietScore = computeDietScore(all);
    const clutterHints = computeClutterHints(all, snapshots);

    return {
      snapshotAt,
      trackingStartedAt,
      totalSessions,
      totalExtensions: all.length,
      totalDiskBytes,
      maxExtensionBytes,
      dormantBytes,
      reclaimedBytes,
      reclaimedCount,
      dormantDaysSetting,
      sortBy,
      activeLens,
      dietScore,
      clutterHints,
      dormant,
      eager,
      heavyweight,
      idle,
      active,
      declarative,
      pinned,
      all,
    };
  }

  private readActiveThemes(): ActiveThemeConfig {
    const wb = vscode.workspace.getConfiguration('workbench');
    return {
      colorTheme: wb.get<string>('colorTheme', '') ?? '',
      iconTheme: wb.get<string>('iconTheme', '') ?? '',
      productIconTheme: wb.get<string>('productIconTheme', '') ?? '',
    };
  }

  private getCurrentWorkspaceHashes(): string[] {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      return [];
    }
    return folders.map((f) => hashWorkspaceUri(f.uri.toString(), this.workspaceHashSalt));
  }
}
