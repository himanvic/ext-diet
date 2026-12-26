import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  buildJsonReport,
  buildMarkdownReport,
  escapeMarkdown,
} from '../src/core/reportBuilder';
import type { AuditSummary } from '../src/core/types';

function makeSummary(): AuditSummary {
  const ext = {
    id: 'pub.xss-test',
    extensionPath: '/secret/client-project/ext',
    displayName: 'Alpha <script>alert(1)</script> & Co',
    version: '1.0.0',
    kind: 'code' as const,
    isEager: false,
    eagerTier: 'none' as const,
    eagerReasons: [],
    isActiveNow: false,
    themeActive: false,
    declarativeLabel: '',
    firstSeenAt: 1_700_000_000_000,
    lastActivatedAt: null,
    activationCount: 0,
    workspacesCount: 1,
    diskBytes: 42 * 1024 * 1024,
    pinned: false,
    daysTracked: 1,
    daysSinceLastUse: null,
    isDormant: false,
    dependents: [],
  };

  return {
    snapshotAt: 1_700_000_000_000,
    trackingStartedAt: 1_700_000_000_000,
    totalSessions: 2,
    totalExtensions: 1,
    totalDiskBytes: ext.diskBytes,
    maxExtensionBytes: ext.diskBytes,
    dormantBytes: 0,
    reclaimedBytes: 10 * 1024 * 1024,
    reclaimedCount: 1,
    dormantDaysSetting: 30,
    sortBy: 'lastUsed',
    activeLens: 'all',
    dietScore: { score: 100, grade: 'A+', headline: 'Lean & well-tuned setup', factors: ['Clean'] },
    clutterHints: [],
    dormant: [],
    eager: [],
    heavyweight: [ext],
    idle: [ext],
    active: [],
    declarative: [],
    pinned: [],
    all: [ext],
  };
}

describe('reportBuilder', () => {
  it('escapes Markdown table/link syntax and produces valid JSON without leaking extensionPath', () => {
    assert.equal(escapeMarkdown('a|b\n[link](x)`c`'), 'a\\|b \\[link\\](x)\\`c\\`');
    const summary = makeSummary();
    const md = buildMarkdownReport(summary, 30);
    assert.ok(md.includes('# ExtDiet — Extension Audit Report'));
    assert.equal(md.includes('<script>'), false);
    assert.equal(md.includes('client-project'), false);

    const parsed = JSON.parse(buildJsonReport(summary, 30)) as { reclaimed: { removals: number } };
    assert.equal(parsed.reclaimed.removals, 1);
  });
});
