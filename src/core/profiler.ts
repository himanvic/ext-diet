import { formatBytes } from './diskScanner';
import type {
  AuditedExtension,
  ClutterHint,
  DietGrade,
  DietScore,
  ExtensionSnapshot,
  FilterLens,
} from './types';

export const HEAVY_LENS_THRESHOLD_BYTES = 20 * 1024 * 1024; // 20 MB
export const EXTREME_WEIGHT_BYTES = 100 * 1024 * 1024; // 100 MB

const MB = 1024 * 1024;

/**
 * Computes a deterministic Diet Health Score (0–100, Grade A+ to F)
 * strictly from local extension telemetry—no remote calls or arbitrary noise.
 */
export function computeDietScore(all: readonly AuditedExtension[]): DietScore {
  if (all.length === 0) {
    return {
      score: 100,
      grade: 'A+',
      headline: 'Zero user extensions installed',
      factors: ['Clean baseline'],
    };
  }

  let score = 100;
  const factors: string[] = [];

  const totalBytes = all.reduce((sum, e) => sum + e.diskBytes, 0);
  const totalMb = totalBytes / MB;
  const starCount = all.filter((e) => e.eagerTier === 'startup').length;
  const bgCount = all.filter((e) => e.eagerTier === 'background').length;
  const dormantCount = all.filter((e) => e.isDormant).length;
  const unusedThemeCount = all.filter((e) => e.kind === 'theme' && !e.themeActive).length;

  if (starCount > 0) {
    const penalty = Math.min(36, starCount * 12);
    score -= penalty;
    factors.push(`-${penalty} (${starCount} high-risk * startup trigger${starCount > 1 ? 's' : ''})`);
  }

  if (bgCount > 0) {
    const penalty = Math.min(18, bgCount * 3);
    score -= penalty;
    factors.push(`-${penalty} (${bgCount} always-loaded background extension${bgCount > 1 ? 's' : ''})`);
  }

  if (dormantCount > 0) {
    const penalty = Math.min(28, dormantCount * 4);
    score -= penalty;
    factors.push(`-${penalty} (${dormantCount} confirmed dormant extension${dormantCount > 1 ? 's' : ''})`);
  }

  if (totalMb > 250) {
    const penalty = Math.min(16, Math.floor((totalMb - 250) / 100) * 2 + 2);
    score -= penalty;
    factors.push(`-${penalty} (${formatBytes(totalBytes)} total extension disk footprint)`);
  }

  if (unusedThemeCount > 0) {
    const penalty = Math.min(8, unusedThemeCount * 2);
    score -= penalty;
    factors.push(`-${penalty} (${unusedThemeCount} unused theme${unusedThemeCount > 1 ? 's' : ''})`);
  }

  score = Math.max(0, Math.min(100, score));

  const grade: DietGrade =
    score >= 95
      ? 'A+'
      : score >= 88
        ? 'A'
        : score >= 80
          ? 'B+'
          : score >= 70
            ? 'B'
            : score >= 58
              ? 'C'
              : score >= 45
                ? 'D'
                : 'F';

  const headline =
    score >= 88
      ? 'Lean & well-tuned setup'
      : score >= 70
        ? 'Healthy with light optimization opportunities'
        : score >= 55
          ? 'Moderate extension overhead detected'
          : 'Heavy bloat or startup overhead detected';

  if (factors.length === 0) {
    factors.push('No startup blockers, dormant extensions, or theme clutter detected');
  }

  return { score, grade, headline, factors };
}

/**
 * Generates factual, 100% local clutter hints from installed extension manifests.
 */
export function computeClutterHints(
  audited: readonly AuditedExtension[],
  snapshots: readonly ExtensionSnapshot[],
): ClutterHint[] {
  const hints: ClutterHint[] = [];
  const snapshotById = new Map(snapshots.map((s) => [s.id.toLowerCase(), s]));

  const unusedThemes = audited.filter((e) => e.kind === 'theme' && !e.themeActive);
  if (unusedThemes.length > 0) {
    const bytes = unusedThemes.reduce((sum, e) => sum + e.diskBytes, 0);
    hints.push({
      id: 'hint:unused-themes',
      kind: 'themes',
      label: 'Unused Themes',
      summary: `${unusedThemes.length} inactive (${formatBytes(bytes)})`,
      detail: `Installed themes not currently active: ${unusedThemes.map((e) => e.displayName).join(', ')}.`,
      extensionIds: unusedThemes.map((e) => e.id),
    });
  }

  const formatters: AuditedExtension[] = [];
  const linters: AuditedExtension[] = [];
  const langTriggers = new Map<string, AuditedExtension[]>();

  for (const ext of audited) {
    const snap = snapshotById.get(ext.id.toLowerCase());
    if (!snap) {
      continue;
    }

    const cats = Array.isArray(snap.packageJSON.categories)
      ? snap.packageJSON.categories
          .filter((c): c is string => typeof c === 'string')
          .map((c) => c.trim().toLowerCase())
      : [];

    if (cats.includes('formatters')) {
      formatters.push(ext);
    }
    if (cats.includes('linters')) {
      linters.push(ext);
    }

    if (ext.kind === 'code' && Array.isArray(snap.packageJSON.activationEvents)) {
      const seenForExt = new Set<string>();
      for (const rawEv of snap.packageJSON.activationEvents) {
        if (typeof rawEv === 'string' && rawEv.startsWith('onLanguage:')) {
          const lang = rawEv.slice('onLanguage:'.length).trim().toLowerCase();
          if (lang && !seenForExt.has(lang)) {
            seenForExt.add(lang);
            const list = langTriggers.get(lang) ?? [];
            list.push(ext);
            langTriggers.set(lang, list);
          }
        }
      }
    }
  }

  if (formatters.length >= 2) {
    hints.push({
      id: 'hint:formatters',
      kind: 'formatters',
      label: 'Formatter Overlap',
      summary: `${formatters.length} formatters installed`,
      detail: `Multiple formatters (${formatters.map((e) => e.displayName).join(', ')}). Verify default formatter settings to avoid conflicts.`,
      extensionIds: formatters.map((e) => e.id),
    });
  }

  if (linters.length >= 2) {
    hints.push({
      id: 'hint:linters',
      kind: 'linters',
      label: 'Linter Overlap',
      summary: `${linters.length} linters installed`,
      detail: `Multiple linters (${linters.map((e) => e.displayName).join(', ')}). Ensure only needed linters run per workspace.`,
      extensionIds: linters.map((e) => e.id),
    });
  }

  const crowdedLanguages = [...langTriggers.entries()]
    .filter(([, exts]) => exts.length >= 3)
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 2);

  for (const [lang, exts] of crowdedLanguages) {
    const bytes = exts.reduce((sum, e) => sum + e.diskBytes, 0);
    hints.push({
      id: `hint:lang:${lang}`,
      kind: 'languageOverlap',
      label: `Shared Trigger: ${lang}`,
      summary: `${exts.length} ext (${formatBytes(bytes)})`,
      detail: `${exts.length} code extensions activate when opening ${lang} files: ${exts.map((e) => e.displayName).join(', ')}.`,
      extensionIds: exts.map((e) => e.id),
    });
  }

  return hints;
}

export function matchesLens(ext: AuditedExtension, lens: FilterLens): boolean {
  switch (lens) {
    case 'all':
      return true;
    case 'heavy':
      return ext.diskBytes >= HEAVY_LENS_THRESHOLD_BYTES;
    case 'safe':
      return ext.dependents.length === 0 && !ext.pinned && !(ext.kind === 'theme' && ext.themeActive);
    case 'themes':
      return ext.kind === 'theme' && !ext.themeActive;
    case 'eager':
      return ext.kind === 'code' && ext.isEager;
  }
}

export function getLensDisplayLabel(lens: FilterLens): string {
  switch (lens) {
    case 'all':
      return 'All Extensions';
    case 'heavy':
      return 'Heavy (> 20 MB)';
    case 'safe':
      return 'Safe to Remove';
    case 'themes':
      return 'Unused Themes';
    case 'eager':
      return 'Always-On Only';
  }
}
