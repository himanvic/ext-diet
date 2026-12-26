import { formatBytes } from './diskScanner';
import type { AuditedExtension, AuditSummary } from './types';

/**
 * Escapes Markdown syntax and strips newlines so untrusted extension names
 * or metadata cannot break report tables or spoof links in tooltips.
 */
export function escapeMarkdown(input: string): string {
  return input
    .replace(/\r?\n/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/\*/g, '\\*')
    .replace(/_/g, '\\_')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeInlineCode(input: string): string {
  return input.replace(/\r?\n/g, ' ').replace(/`/g, "'").replace(/\|/g, '\\|');
}

function formatMarkdownTable(items: AuditedExtension[], detailFn: (e: AuditedExtension) => string): string {
  if (items.length === 0) {
    return '_None_\n';
  }
  const rows = [
    '| Extension | ID | Disk Size | Details |',
    '| :--- | :--- | ---: | :--- |',
    ...items.map(
      (e) =>
        `| ${escapeMarkdown(e.displayName)} | \`${escapeInlineCode(e.id)}\` | ${formatBytes(e.diskBytes)} | ${detailFn(e)} |`,
    ),
  ];
  return `${rows.join('\n')}\n`;
}

export function buildMarkdownReport(summary: AuditSummary, dormantDays: number): string {
  const generatedAt = new Date().toISOString();
  const trackingSince = new Date(summary.trackingStartedAt).toISOString();

  const allSorted = [...summary.all].sort((a, b) => b.diskBytes - a.diskBytes);
  const allDormant = allSorted.filter((e) => e.isDormant);
  const allEager = allSorted.filter((e) => e.kind === 'code' && e.isEager);
  const allIdle = allSorted.filter(
    (e) => e.kind === 'code' && !e.isEager && !e.pinned && !e.isDormant && !e.isActiveNow,
  );
  const allActive = allSorted.filter((e) => e.kind === 'code' && !e.isEager && e.isActiveNow);
  const allDeclarative = allSorted.filter((e) => e.kind === 'theme' || e.kind === 'declarative');

  const hintsSection =
    summary.clutterHints.length === 0
      ? '_No local clutter detected._\n'
      : `${summary.clutterHints.map((h) => `- **${escapeMarkdown(h.label)}** (${escapeMarkdown(h.summary)}): ${escapeMarkdown(h.detail)}`).join('\n')}\n`;

  return [
    '# ExtDiet — Extension Audit Report',
    '',
    `- **Generated:** ${generatedAt}`,
    `- **Diet Score:** **${summary.dietScore.grade}** (${summary.dietScore.score}/100) — ${summary.dietScore.headline}`,
    `- **Tracking Since:** ${trackingSince} (${summary.totalSessions} session(s))`,
    `- **Installed User Extensions:** ${summary.totalExtensions}`,
    `- **Total Extension Disk Footprint:** ${formatBytes(summary.totalDiskBytes)}`,
    `- **Cumulative Space Reclaimed:** ${formatBytes(summary.reclaimedBytes)} (${summary.reclaimedCount} removal(s))`,
    `- **Dormant Threshold:** ${dormantDays} days`,
    '',
    '## Local Clutter Hints',
    '',
    hintsSection,
    `## 1. Confirmed Dormant (${allDormant.length} · ${formatBytes(summary.dormantBytes)})`,
    '',
    formatMarkdownTable(allDormant, (e) =>
      e.daysSinceLastUse === null ? `Never used (${e.daysTracked}d tracked)` : `Unused ${e.daysSinceLastUse}d`,
    ),
    `## 2. Always-On / Startup Risks (${allEager.length})`,
    '',
    formatMarkdownTable(allEager, (e) =>
      e.eagerTier === 'startup'
        ? `High-Risk Startup (\`${e.eagerReasons.join(', ')}\`)`
        : `Background (\`${e.eagerReasons.join(', ')}\`)`,
    ),
    `## 3. Heavyweight / Disk Bloat (Top 20 of ${allSorted.length})`,
    '',
    formatMarkdownTable(allSorted.slice(0, 20), (e) => {
      const share =
        summary.totalDiskBytes > 0 ? `${((e.diskBytes / summary.totalDiskBytes) * 100).toFixed(1)}%` : '0.0%';
      return `${e.kind}${e.pinned ? ' (Pinned)' : ''} · ${share}`;
    }),
    `## 4. Idle / Tracking (${allIdle.length})`,
    '',
    formatMarkdownTable(allIdle, (e) => `Day ${e.daysTracked + 1}/${dormantDays}`),
    `## 5. Active This Session (${allActive.length})`,
    '',
    formatMarkdownTable(allActive, (e) => `${e.activationCount} session(s)`),
    `## 6. Themes & Declarative (${allDeclarative.length})`,
    '',
    formatMarkdownTable(allDeclarative, (e) => e.declarativeLabel),
  ].join('\n');
}

export function buildJsonReport(summary: AuditSummary, dormantDays: number): string {
  const allSorted = [...summary.all].sort((a, b) => b.diskBytes - a.diskBytes);
  const payload = {
    generatedAt: new Date().toISOString(),
    trackingStartedAt: new Date(summary.trackingStartedAt).toISOString(),
    totalSessions: summary.totalSessions,
    dormantThresholdDays: dormantDays,
    dietScore: summary.dietScore,
    reclaimed: {
      bytes: summary.reclaimedBytes,
      removals: summary.reclaimedCount,
    },
    clutterHints: summary.clutterHints,
    totals: {
      extensions: summary.totalExtensions,
      diskBytes: summary.totalDiskBytes,
      dormantCount: allSorted.filter((e) => e.isDormant).length,
      dormantBytes: summary.dormantBytes,
      eagerCount: allSorted.filter((e) => e.kind === 'code' && e.isEager).length,
    },
    extensions: allSorted.map((e) => ({
      id: e.id,
      displayName: e.displayName,
      version: e.version,
      kind: e.kind,
      eagerTier: e.eagerTier,
      eagerReasons: e.eagerReasons,
      isDormant: e.isDormant,
      isActiveNow: e.isActiveNow,
      pinned: e.pinned,
      diskBytes: e.diskBytes,
      daysTracked: e.daysTracked,
      lastActivatedAt: e.lastActivatedAt ? new Date(e.lastActivatedAt).toISOString() : null,
      activationCount: e.activationCount,
      workspacesCount: e.workspacesCount,
      dependents: e.dependents.map((d) => d.id),
    })),
  };
  return JSON.stringify(payload, null, 2);
}
