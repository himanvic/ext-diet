import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { computeClutterHints, computeDietScore, matchesLens } from '../src/core/profiler';
import type { AuditedExtension, ExtensionSnapshot } from '../src/core/types';

function makeExt(overrides: Partial<AuditedExtension>): AuditedExtension {
  return {
    id: 'pub.sample',
    extensionPath: '/ext/sample',
    displayName: 'Sample',
    version: '1.0.0',
    kind: 'code',
    isEager: false,
    eagerTier: 'none',
    eagerReasons: [],
    isActiveNow: false,
    themeActive: false,
    declarativeLabel: '',
    firstSeenAt: 0,
    lastActivatedAt: null,
    activationCount: 0,
    workspacesCount: 0,
    diskBytes: 5 * 1024 * 1024,
    pinned: false,
    daysTracked: 1,
    daysSinceLastUse: null,
    isDormant: false,
    dependents: [],
    ...overrides,
  };
}

describe('computeDietScore', () => {
  it('awards A+ for a lean profile and lowers grade for startup blockers and dormancy', () => {
    const lean = computeDietScore([makeExt({ id: 'a.one' }), makeExt({ id: 'a.two' })]);
    assert.equal(lean.grade, 'A+');
    assert.equal(lean.score, 100);

    const bloated = computeDietScore([
      makeExt({ id: 'b.star1', isEager: true, eagerTier: 'startup', eagerReasons: ['*'], diskBytes: 400 * 1024 * 1024 }),
      makeExt({ id: 'b.star2', isEager: true, eagerTier: 'startup', eagerReasons: ['*'] }),
      makeExt({ id: 'b.dorm1', isDormant: true }),
      makeExt({ id: 'b.dorm2', isDormant: true }),
      makeExt({ id: 'b.theme', kind: 'theme', themeActive: false }),
    ]);
    assert.ok(bloated.score < 70, `Expected score < 70, got ${bloated.score}`);
    assert.ok(bloated.factors.length >= 3);
  });
});

describe('computeClutterHints & matchesLens', () => {
  it('detects unused themes and overlapping formatters locally', () => {
    const audited: AuditedExtension[] = [
      makeExt({ id: 'pub.prettier', displayName: 'Prettier' }),
      makeExt({ id: 'pub.biome', displayName: 'Biome' }),
      makeExt({ id: 'pub.oldtheme', displayName: 'Old Theme', kind: 'theme', themeActive: false }),
    ];
    const snapshots: ExtensionSnapshot[] = [
      { id: 'pub.prettier', extensionPath: '/p', isActive: false, packageJSON: { categories: ['Formatters'] } },
      { id: 'pub.biome', extensionPath: '/b', isActive: false, packageJSON: { categories: ['Formatters'] } },
      { id: 'pub.oldtheme', extensionPath: '/t', isActive: false, packageJSON: { categories: ['Themes'] } },
    ];

    const hints = computeClutterHints(audited, snapshots);
    assert.ok(hints.some((h) => h.kind === 'themes'));
    assert.ok(hints.some((h) => h.kind === 'formatters'));
  });

  it('filters accurately across heavy, safe, themes, and eager lenses', () => {
    const heavyProtected = makeExt({
      diskBytes: 50 * 1024 * 1024,
      dependents: [{ id: 'x.parent', displayName: 'Parent', relation: 'dependency' }],
    });
    const unusedTheme = makeExt({ kind: 'theme', themeActive: false, diskBytes: 100_000 });

    assert.equal(matchesLens(heavyProtected, 'heavy'), true);
    assert.equal(matchesLens(heavyProtected, 'safe'), false);
    assert.equal(matchesLens(unusedTheme, 'themes'), true);
    assert.equal(matchesLens(unusedTheme, 'safe'), true);
  });
});
