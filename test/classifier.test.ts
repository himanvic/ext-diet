import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  buildDependentsMap,
  classifyExtension,
  evaluateDormancy,
  isAuditableExtension,
  resolveDisplayName,
} from '../src/core/classifier';
import { type ActiveThemeConfig, type ExtensionSnapshot, SELF_EXTENSION_ID } from '../src/core/types';

const activeThemes: ActiveThemeConfig = {
  colorTheme: 'One Dark Pro',
  iconTheme: 'material-icon-theme',
  productIconTheme: 'fluent-icons',
};

describe('isAuditableExtension', () => {
  it('excludes built-in extensions and ExtDiet itself', () => {
    const builtin: ExtensionSnapshot = {
      id: 'vscode.git',
      extensionPath: '/app/git',
      isActive: true,
      packageJSON: { isBuiltin: true, main: './dist/main.js' },
    };
    const selfExt: ExtensionSnapshot = {
      id: SELF_EXTENSION_ID.toUpperCase(),
      extensionPath: '/ext/ext-diet',
      isActive: true,
      packageJSON: { main: './dist/extension.js' },
    };
    const userExt: ExtensionSnapshot = {
      id: 'esbenp.prettier-vscode',
      extensionPath: '/ext/prettier',
      isActive: false,
      packageJSON: { main: './dist/extension.js' },
    };

    assert.equal(isAuditableExtension(builtin), false);
    assert.equal(isAuditableExtension(selfExt), false);
    assert.equal(isAuditableExtension(userExt), true);
  });
});

describe('classifyExtension (zero false positives)', () => {
  it('classifies Python and Jupyter as CODE even when they declare companion extensionPack', () => {
    const python = classifyExtension(
      {
        main: './out/client/extension.js',
        extensionPack: ['ms-python.vscode-pylance', 'ms-python.debugpy'],
        contributes: {
          languages: [{ id: 'python' }],
          taskDefinitions: [{ type: 'python' }],
        },
      },
      activeThemes,
      'ms-python.python',
    );
    assert.equal(python.kind, 'code');

    const jupyter = classifyExtension(
      {
        main: './dist/extension.node.js',
        extensionPack: ['ms-toolsai.jupyter-keymap', 'ms-toolsai.vscode-jupyter-cell-tags'],
        contributes: {
          notebooks: [{ type: 'jupyter-notebook' }],
        },
      },
      activeThemes,
      'ms-toolsai.jupyter',
    );
    assert.equal(jupyter.kind, 'code');
  });

  it('keeps true Extension Packs in declarative', () => {
    const javaPack = classifyExtension(
      {
        main: './dist/extension.js',
        categories: ['Extension Packs'],
        extensionPack: ['redhat.java', 'vscjava.vscode-java-debug'],
      },
      activeThemes,
      'vscjava.vscode-java-pack',
    );
    assert.equal(javaPack.kind, 'declarative');
    assert.equal(javaPack.declarativeLabel, 'Extension Pack');
  });

  it('keeps JS-backed icon themes in theme instead of Always-On', () => {
    const materialIcons = classifyExtension(
      {
        main: './dist/extension.js',
        activationEvents: ['onStartupFinished'],
        contributes: {
          iconThemes: [{ id: 'material-icon-theme', label: 'Material Icon Theme' }],
        },
      },
      activeThemes,
      'PKief.material-icon-theme',
    );
    assert.equal(materialIcons.kind, 'theme');
    assert.equal(materialIcons.themeActive, true);
    assert.equal(materialIcons.isEager, false);
  });

  it('differentiates high-risk (*) startup from onStartupFinished background loaders', () => {
    const star = classifyExtension(
      { main: './dist/index.js', activationEvents: ['*', 'onStartupFinished'] },
      activeThemes,
      'pub.star',
    );
    assert.equal(star.eagerTier, 'startup');

    const bg = classifyExtension(
      { main: './dist/index.js', activationEvents: ['onStartupFinished'] },
      activeThemes,
      'pub.bg',
    );
    assert.equal(bg.eagerTier, 'background');
  });

  it('does not misclassify webpack-style IDs as packs or theme+* extensions as harmless themes', () => {
    const webpackTool = classifyExtension(
      {
        main: './dist/extension.js',
        extensionPack: ['pub.companion'],
      },
      activeThemes,
      'pub.webpack-helper',
    );
    assert.equal(webpackTool.kind, 'code');

    const themeWithStar = classifyExtension(
      {
        main: './dist/extension.js',
        activationEvents: ['*'],
        contributes: {
          themes: [{ id: 'custom-theme', label: 'Custom Theme' }],
        },
      },
      activeThemes,
      'pub.heavy-theme-blocker',
    );
    assert.equal(themeWithStar.kind, 'code');
    assert.equal(themeWithStar.eagerTier, 'startup');
  });
});

describe('evaluateDormancy & buildDependentsMap', () => {
  const DAY = 86_400_000;

  it('clamps safely on backward system clock skew', () => {
    const skewed = evaluateDormancy({
      kind: 'code',
      isEager: false,
      pinned: false,
      isActiveNow: false,
      firstSeenAt: 100 * DAY,
      lastActivatedAt: null,
      now: 10 * DAY,
      dormantDays: 30,
    });
    assert.equal(skewed.daysTracked, 0);
    assert.equal(skewed.isDormant, false);
  });

  it('never marks a Day-1 extension as confirmed dormant and promotes after dormantDays', () => {
    const day2 = evaluateDormancy({
      kind: 'code',
      isEager: false,
      pinned: false,
      isActiveNow: false,
      firstSeenAt: 10_000,
      lastActivatedAt: null,
      now: 10_000 + 2 * DAY,
      dormantDays: 30,
    });
    assert.equal(day2.isDormant, false);

    const day30 = evaluateDormancy({
      kind: 'code',
      isEager: false,
      pinned: false,
      isActiveNow: false,
      firstSeenAt: 10_000,
      lastActivatedAt: null,
      now: 10_000 + 30 * DAY,
      dormantDays: 30,
    });
    assert.equal(day30.isDormant, true);
  });

  it('tracks reverse dependencies and resolves display names cleanly', () => {
    const snapshots: ExtensionSnapshot[] = [
      {
        id: 'ms-python.python',
        extensionPath: '/py',
        isActive: false,
        packageJSON: {
          displayName: 'Python',
          extensionDependencies: ['ms-python.vscode-pylance'],
        },
      },
      {
        id: 'ms-python.vscode-pylance',
        extensionPath: '/pylance',
        isActive: false,
        packageJSON: { displayName: 'Pylance' },
      },
    ];

    const map = buildDependentsMap(snapshots);
    assert.equal(map.get('ms-python.vscode-pylance')?.[0]?.displayName, 'Python');
    assert.equal(resolveDisplayName('pub.foo', { displayName: '%displayName%', name: 'foo' }), 'foo');
  });
});
