/**
 * Core domain types for ExtDiet.
 * Kept strictly free of `vscode` imports so all business logic, analytics,
 * and report builders remain deterministic and unit-testable in plain Node.js.
 */

export const SELF_EXTENSION_ID = 'himanvic.ext-diet';
export const CURRENT_SCHEMA_VERSION = 3;

export type ExtensionKind = 'code' | 'theme' | 'declarative';
export type EagerTier = 'startup' | 'background' | 'none';
export type SortMode = 'lastUsed' | 'diskSize';
export type FilterLens = 'all' | 'heavy' | 'safe' | 'themes' | 'eager';
export type DietGrade = 'A+' | 'A' | 'B+' | 'B' | 'C' | 'D' | 'F';

export type AuditBucketId =
  | 'dormant'
  | 'eager'
  | 'heavyweight'
  | 'idle'
  | 'active'
  | 'declarative'
  | 'pinned';

export interface ThemeContribution {
  id?: string;
  label?: string;
}

/** Minimal subset of an extension's package.json inspected locally by ExtDiet. */
export interface ExtensionManifest {
  name?: string;
  displayName?: string;
  version?: string;
  isBuiltin?: boolean;
  main?: string;
  browser?: string;
  categories?: unknown;
  activationEvents?: unknown;
  extensionPack?: unknown;
  extensionDependencies?: unknown;
  contributes?: {
    themes?: ThemeContribution[];
    iconThemes?: ThemeContribution[];
    productIconThemes?: ThemeContribution[];
    snippets?: unknown[];
    keybindings?: unknown[];
    grammars?: unknown[];
    languages?: unknown[];
    debuggers?: unknown[];
    taskDefinitions?: unknown[];
    notebooks?: unknown[];
    notebookRenderer?: unknown[];
    breakpoints?: unknown[];
    customEditors?: unknown[];
  };
}

/** Plain, testable snapshot of one installed extension. */
export interface ExtensionSnapshot {
  id: string;
  extensionPath: string;
  isActive: boolean;
  packageJSON: ExtensionManifest;
}

/** Active workbench theme settings used to eliminate false positives on themes. */
export interface ActiveThemeConfig {
  colorTheme: string;
  iconTheme: string;
  productIconTheme: string;
}

/** Output of deterministic classification for a single extension. */
export interface ClassificationResult {
  kind: ExtensionKind;
  isEager: boolean;
  eagerTier: EagerTier;
  eagerReasons: string[];
  themeActive: boolean;
  declarativeLabel: string;
}

/** Per-extension record persisted in globalStorageUri/usage-db.json. */
export interface StoredExtensionRecord {
  displayName: string;
  version: string;
  kind: ExtensionKind;
  isEager: boolean;
  firstSeenAt: number;
  lastActivatedAt: number | null;
  activationCount: number;
  workspaces: string[];
  diskBytes: number;
  diskScannedVersion: string;
  pinned: boolean;
  pinnedUpdatedAt: number;
  missingSinceAt: number | null;
}

/** Top-level persisted database schema (v3, seamlessly migrates v1 & v2). */
export interface UsageDatabase {
  schemaVersion: number;
  trackingStartedAt: number;
  totalSessions: number;
  reclaimedBytes: number;
  reclaimedCount: number;
  extensions: Record<string, StoredExtensionRecord>;
}

/** Reverse-dependency reference for dependency-safe uninstall warnings. */
export interface DependentRef {
  id: string;
  displayName: string;
  relation: 'dependency' | 'pack';
}

/** Local hygiene hint computed deterministically from installed manifests. */
export interface ClutterHint {
  id: string;
  kind: 'themes' | 'formatters' | 'linters' | 'languageOverlap';
  label: string;
  summary: string;
  detail: string;
  extensionIds: string[];
}

/** Deterministic Diet Health Score computed for the Overview card and reports. */
export interface DietScore {
  score: number;
  grade: DietGrade;
  headline: string;
  factors: string[];
}

/** Merged live + persisted view model used by UI providers, commands, and reports. */
export interface AuditedExtension {
  id: string;
  extensionPath: string;
  displayName: string;
  version: string;
  kind: ExtensionKind;
  isEager: boolean;
  eagerTier: EagerTier;
  eagerReasons: string[];
  isActiveNow: boolean;
  themeActive: boolean;
  declarativeLabel: string;
  firstSeenAt: number;
  lastActivatedAt: number | null;
  activationCount: number;
  workspacesCount: number;
  diskBytes: number;
  pinned: boolean;
  daysTracked: number;
  daysSinceLastUse: number | null;
  isDormant: boolean;
  dependents: DependentRef[];
}

export interface AuditSummary {
  snapshotAt: number;
  trackingStartedAt: number;
  totalSessions: number;
  totalExtensions: number;
  totalDiskBytes: number;
  maxExtensionBytes: number;
  dormantBytes: number;
  reclaimedBytes: number;
  reclaimedCount: number;
  dormantDaysSetting: number;
  sortBy: SortMode;
  activeLens: FilterLens;
  dietScore: DietScore;
  clutterHints: ClutterHint[];
  dormant: AuditedExtension[];
  eager: AuditedExtension[];
  heavyweight: AuditedExtension[];
  idle: AuditedExtension[];
  active: AuditedExtension[];
  declarative: AuditedExtension[];
  pinned: AuditedExtension[];
  all: AuditedExtension[];
}

export interface ExtDietSettings {
  dormantDays: number;
  sortBy: SortMode;
  showStatusBar: boolean;
  statusBarThreshold: number;
  showActivityBadge: boolean;
}
