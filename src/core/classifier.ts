import {
  type ActiveThemeConfig,
  type ClassificationResult,
  type DependentRef,
  type EagerTier,
  type ExtensionKind,
  type ExtensionManifest,
  type ExtensionSnapshot,
  SELF_EXTENSION_ID,
  type ThemeContribution,
} from './types';

const MS_PER_DAY = 86_400_000;
const EAGER_ACTIVATION_EVENTS = new Set(['*', 'onStartupFinished']);

export function isAuditableExtension(ext: ExtensionSnapshot): boolean {
  if (ext.packageJSON?.isBuiltin === true) {
    return false;
  }
  if (ext.id.toLowerCase() === SELF_EXTENSION_ID.toLowerCase()) {
    return false;
  }
  return true;
}

export function resolveDisplayName(id: string, pkg: ExtensionManifest): string {
  const display = typeof pkg.displayName === 'string' ? pkg.displayName.trim() : '';
  if (display.length > 0 && !(display.startsWith('%') && display.endsWith('%'))) {
    return display;
  }
  const name = typeof pkg.name === 'string' ? pkg.name.trim() : '';
  return name.length > 0 ? name : id;
}

export function detectEagerEvents(pkg: ExtensionManifest): string[] {
  if (!Array.isArray(pkg.activationEvents)) {
    return [];
  }
  const found: string[] = [];
  for (const event of pkg.activationEvents) {
    if (typeof event === 'string' && EAGER_ACTIVATION_EVENTS.has(event)) {
      if (!found.includes(event)) {
        found.push(event);
      }
    }
  }
  return found;
}

export function resolveEagerTier(eagerReasons: string[]): EagerTier {
  if (eagerReasons.includes('*')) {
    return 'startup';
  }
  if (eagerReasons.includes('onStartupFinished')) {
    return 'background';
  }
  return 'none';
}

function hasExecutableEntryPoint(pkg: ExtensionManifest): boolean {
  return (
    (typeof pkg.main === 'string' && pkg.main.trim().length > 0) ||
    (typeof pkg.browser === 'string' && pkg.browser.trim().length > 0)
  );
}

function hasCategory(pkg: ExtensionManifest, target: string): boolean {
  if (!Array.isArray(pkg.categories)) {
    return false;
  }
  const needle = target.toLowerCase();
  return pkg.categories.some((c) => typeof c === 'string' && c.trim().toLowerCase() === needle);
}

function matchesActiveTheme(
  themes: ThemeContribution[] | undefined,
  activeValue: string,
): boolean {
  if (!activeValue || !Array.isArray(themes) || themes.length === 0) {
    return false;
  }
  const target = activeValue.trim();
  return themes.some((t) => {
    const id = typeof t?.id === 'string' ? t.id.trim() : '';
    const label = typeof t?.label === 'string' ? t.label.trim() : '';
    return (id.length > 0 && id === target) || (label.length > 0 && label === target);
  });
}

function hasAnyThemes(pkg: ExtensionManifest): boolean {
  const c = pkg.contributes;
  if (!c) {
    return false;
  }
  return (
    (Array.isArray(c.themes) && c.themes.length > 0) ||
    (Array.isArray(c.iconThemes) && c.iconThemes.length > 0) ||
    (Array.isArray(c.productIconThemes) && c.productIconThemes.length > 0)
  );
}

function hasRuntimeToolingContributions(pkg: ExtensionManifest): boolean {
  const c = pkg.contributes;
  if (!c) {
    return false;
  }
  return (
    (Array.isArray(c.debuggers) && c.debuggers.length > 0) ||
    (Array.isArray(c.notebooks) && c.notebooks.length > 0) ||
    (Array.isArray(c.notebookRenderer) && c.notebookRenderer.length > 0) ||
    (Array.isArray(c.taskDefinitions) && c.taskDefinitions.length > 0) ||
    (Array.isArray(c.breakpoints) && c.breakpoints.length > 0) ||
    (Array.isArray(c.customEditors) && c.customEditors.length > 0) ||
    (Array.isArray(c.languages) && c.languages.length > 0) ||
    (Array.isArray(c.grammars) && c.grammars.length > 0)
  );
}

function isPureExtensionPack(pkg: ExtensionManifest): boolean {
  if (!Array.isArray(pkg.extensionPack) || pkg.extensionPack.length === 0) {
    return false;
  }
  if (!hasExecutableEntryPoint(pkg)) {
    return true;
  }
  if (hasRuntimeToolingContributions(pkg)) {
    return false;
  }
  return hasCategory(pkg, 'Extension Packs');
}

function describeDeclarativeKind(pkg: ExtensionManifest): string {
  if (Array.isArray(pkg.extensionPack) && pkg.extensionPack.length > 0) {
    return 'Extension Pack';
  }
  const c = pkg.contributes;
  if (c) {
    if (Array.isArray(c.snippets) && c.snippets.length > 0) {
      return 'Snippets';
    }
    if (Array.isArray(c.keybindings) && c.keybindings.length > 0) {
      return 'Keymap';
    }
    if (
      (Array.isArray(c.grammars) && c.grammars.length > 0) ||
      (Array.isArray(c.languages) && c.languages.length > 0)
    ) {
      return 'Language / Grammar';
    }
  }
  return 'Declarative';
}

/**
 * Deterministic extension classifier with zero false positives across
 * pure extension packs, JS-backed icon themes, and companion-bundling runtimes.
 */
export function classifyExtension(
  pkg: ExtensionManifest,
  themes: ActiveThemeConfig,
  _id: string = '',
): ClassificationResult {
  if (isPureExtensionPack(pkg)) {
    return {
      kind: 'declarative',
      isEager: false,
      eagerTier: 'none',
      eagerReasons: [],
      themeActive: false,
      declarativeLabel: 'Extension Pack',
    };
  }

  const eagerReasons = detectEagerEvents(pkg);

  if (hasAnyThemes(pkg) && !hasRuntimeToolingContributions(pkg) && !eagerReasons.includes('*')) {
    const c = pkg.contributes;
    const isActiveTheme =
      matchesActiveTheme(c?.themes, themes.colorTheme) ||
      matchesActiveTheme(c?.iconThemes, themes.iconTheme) ||
      matchesActiveTheme(c?.productIconThemes, themes.productIconTheme);

    return {
      kind: 'theme',
      isEager: false,
      eagerTier: 'none',
      eagerReasons: [],
      themeActive: isActiveTheme,
      declarativeLabel: isActiveTheme ? 'Active Theme' : 'Unused Theme',
    };
  }

  if (!hasExecutableEntryPoint(pkg)) {
    return {
      kind: 'declarative',
      isEager: false,
      eagerTier: 'none',
      eagerReasons: [],
      themeActive: false,
      declarativeLabel: describeDeclarativeKind(pkg),
    };
  }

  const eagerTier = resolveEagerTier(eagerReasons);

  return {
    kind: 'code',
    isEager: eagerTier !== 'none',
    eagerTier,
    eagerReasons,
    themeActive: false,
    declarativeLabel: '',
  };
}

export function evaluateDormancy(params: {
  kind: ExtensionKind;
  isEager: boolean;
  pinned: boolean;
  isActiveNow: boolean;
  firstSeenAt: number;
  lastActivatedAt: number | null;
  now: number;
  dormantDays: number;
}): { daysTracked: number; daysSinceLastUse: number | null; isDormant: boolean } {
  if (params.now < params.firstSeenAt) {
    return {
      daysTracked: 0,
      daysSinceLastUse: params.lastActivatedAt !== null ? 0 : null,
      isDormant: false,
    };
  }

  const daysTracked = Math.max(0, Math.floor((params.now - params.firstSeenAt) / MS_PER_DAY));
  const daysSinceLastUse =
    params.lastActivatedAt !== null
      ? Math.max(0, Math.floor((params.now - params.lastActivatedAt) / MS_PER_DAY))
      : null;

  if (params.kind !== 'code' || params.isEager || params.pinned || params.isActiveNow) {
    return { daysTracked, daysSinceLastUse, isDormant: false };
  }

  const isDormant =
    daysSinceLastUse !== null
      ? daysSinceLastUse >= params.dormantDays
      : daysTracked >= params.dormantDays;

  return { daysTracked, daysSinceLastUse, isDormant };
}

export function buildDependentsMap(snapshots: ExtensionSnapshot[]): Map<string, DependentRef[]> {
  const map = new Map<string, DependentRef[]>();

  const addRef = (targetRaw: unknown, source: ExtensionSnapshot, relation: 'dependency' | 'pack') => {
    if (typeof targetRaw !== 'string') {
      return;
    }
    const targetKey = targetRaw.trim().toLowerCase();
    if (!targetKey || targetKey === source.id.toLowerCase()) {
      return;
    }
    const list = map.get(targetKey) ?? [];
    if (!list.some((item) => item.id.toLowerCase() === source.id.toLowerCase())) {
      list.push({
        id: source.id,
        displayName: resolveDisplayName(source.id, source.packageJSON),
        relation,
      });
      map.set(targetKey, list);
    }
  };

  for (const ext of snapshots) {
    const deps = ext.packageJSON?.extensionDependencies;
    if (Array.isArray(deps)) {
      for (const dep of deps) {
        addRef(dep, ext, 'dependency');
      }
    }
    const pack = ext.packageJSON?.extensionPack;
    if (Array.isArray(pack)) {
      for (const member of pack) {
        addRef(member, ext, 'pack');
      }
    }
  }

  return map;
}
