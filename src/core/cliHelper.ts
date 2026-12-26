/**
 * Pure, unit-testable CLI helper for generating safe disable commands.
 * Zero `vscode` imports.
 */

const VALID_EXTENSION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9-]*\.[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const MAX_EXTENSION_ID_LENGTH = 200;

export function isValidExtensionId(id: string): boolean {
  if (typeof id !== 'string') {
    return false;
  }
  if (id.length === 0 || id.length > MAX_EXTENSION_ID_LENGTH) {
    return false;
  }
  if (id.includes('..')) {
    return false;
  }
  return VALID_EXTENSION_ID_RE.test(id);
}

export function detectCliBinary(appName: string): string {
  const app = appName.toLowerCase();
  if (app.includes('codium')) {
    return 'codium';
  }
  if (app.includes('cursor')) {
    return 'cursor';
  }
  if (app.includes('windsurf')) {
    return 'windsurf';
  }
  if (app.includes('insiders')) {
    return 'code-insiders';
  }
  return 'code';
}

export interface DisableCliResult {
  command: string;
  validIds: string[];
  skipped: string[];
}

export function buildDisableCliCommand(
  appName: string,
  ids: readonly string[],
): DisableCliResult {
  const binary = detectCliBinary(appName);
  const seen = new Set<string>();
  const validIds: string[] = [];
  const skipped: string[] = [];

  for (const rawId of ids) {
    const id = rawId.trim();
    if (!isValidExtensionId(id)) {
      skipped.push(rawId);
      continue;
    }
    const lower = id.toLowerCase();
    if (seen.has(lower)) {
      continue;
    }
    seen.add(lower);
    validIds.push(id);
  }

  if (validIds.length === 0) {
    return { command: '', validIds: [], skipped };
  }

  const flags = validIds.map((id) => `--disable-extension ${id}`).join(' ');
  return { command: `${binary} ${flags}`, validIds, skipped };
}
