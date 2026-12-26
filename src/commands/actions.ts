import * as vscode from 'vscode';
import { buildDisableCliCommand, detectCliBinary } from '../core/cliHelper';
import { formatBytes } from '../core/diskScanner';
import { getLensDisplayLabel, HEAVY_LENS_THRESHOLD_BYTES } from '../core/profiler';
import type { ExtensionTracker } from '../core/tracker';
import type { AuditedExtension, DependentRef, FilterLens } from '../core/types';
import type { AuditTreeNode } from '../ui/auditTreeProvider';

function formatDependentNotice(dependents: readonly DependentRef[]): string {
  const requiredBy = dependents.filter((d) => d.relation === 'dependency').map((d) => d.displayName);
  const inPacks = dependents.filter((d) => d.relation === 'pack').map((d) => d.displayName);
  const parts: string[] = [];
  if (requiredBy.length > 0) {
    parts.push(`Required by ${requiredBy.join(', ')}`);
  }
  if (inPacks.length > 0) {
    parts.push(`Part of pack: ${inPacks.join(', ')}`);
  }
  return parts.join(' · ');
}

function buildDependencyWarning(ext: AuditedExtension): string {
  if (ext.dependents.length === 0) {
    return '';
  }
  const hasHardDep = ext.dependents.some((d) => d.relation === 'dependency');
  const suffix = hasHardDep ? ' Uninstalling may break dependent extensions.' : '';
  return `\n\nNotice: ${formatDependentNotice(ext.dependents)}.${suffix}`;
}

async function resolveTargetExtension(
  tracker: ExtensionTracker,
  node?: AuditTreeNode,
  filterIds?: readonly string[],
): Promise<AuditedExtension | undefined> {
  if (node && node.type === 'extension') {
    return node.ext;
  }

  const summary = tracker.getLatestSummary() ?? (await tracker.ensureInitializedAndScan());
  const pool =
    filterIds && filterIds.length > 0
      ? summary.all.filter((ext) =>
          filterIds.some((id) => id.toLowerCase() === ext.id.toLowerCase()),
        )
      : summary.all;

  if (pool.length === 0) {
    void vscode.window.showInformationMessage('ExtDiet: No matching extensions found.');
    return undefined;
  }

  const sorted = [...pool].sort((a, b) => b.diskBytes - a.diskBytes);
  const picked = await vscode.window.showQuickPick(
    sorted.map((ext) => ({
      label: ext.displayName,
      description: `${ext.id} · ${formatBytes(ext.diskBytes)}`,
      ext,
    })),
    { placeHolder: 'Select an extension to inspect' },
  );

  return picked?.ext;
}

interface CleanPickItem extends vscode.QuickPickItem {
  ext?: AuditedExtension;
}

async function runLensPicker(tracker: ExtensionTracker): Promise<void> {
  const summary = tracker.getLatestSummary() ?? (await tracker.ensureInitializedAndScan());
  const current = tracker.getActiveLens();

  const heavyCount = summary.all.filter((e) => e.diskBytes >= HEAVY_LENS_THRESHOLD_BYTES).length;
  const safeCount = summary.all.filter(
    (e) => e.dependents.length === 0 && !e.pinned && !(e.kind === 'theme' && e.themeActive),
  ).length;
  const unusedThemeCount = summary.all.filter((e) => e.kind === 'theme' && !e.themeActive).length;
  const eagerCount = summary.all.filter((e) => e.kind === 'code' && e.isEager).length;

  const options: Array<{ label: string; description: string; detail: string; value: FilterLens }> = [
    {
      label: `${current === 'all' ? '$(check) ' : ''}All Extensions`,
      description: `${summary.all.length} total`,
      detail: 'Show every user-installed extension across all buckets',
      value: 'all',
    },
    {
      label: `${current === 'heavy' ? '$(check) ' : ''}Heavy (> 20 MB)`,
      description: `${heavyCount} extensions`,
      detail: 'Focus on the largest disk-space consumers',
      value: 'heavy',
    },
    {
      label: `${current === 'safe' ? '$(check) ' : ''}Safe to Remove`,
      description: `${safeCount} extensions`,
      detail: 'Excludes pinned items, active themes, and extensions required by dependents',
      value: 'safe',
    },
    {
      label: `${current === 'themes' ? '$(check) ' : ''}Unused Themes`,
      description: `${unusedThemeCount} themes`,
      detail: 'Installed color and icon themes not currently active',
      value: 'themes',
    },
    {
      label: `${current === 'eager' ? '$(check) ' : ''}Always-On Only`,
      description: `${eagerCount} extensions`,
      detail: 'Extensions declaring * or onStartupFinished activation events',
      value: 'eager',
    },
  ];

  const picked = await vscode.window.showQuickPick(options, {
    title: 'ExtDiet: Select Profiler Lens',
    placeHolder: `Current lens: ${getLensDisplayLabel(current)}`,
  });

  if (picked) {
    await tracker.setLens(picked.value);
  }
}

async function runQuickCleanWizard(tracker: ExtensionTracker): Promise<void> {
  const summary = tracker.getLatestSummary() ?? (await tracker.ensureInitializedAndScan());
  const seen = new Set<string>();
  const items: CleanPickItem[] = [];

  const addSection = (title: string, list: AuditedExtension[], preselect: boolean) => {
    const filtered = list.filter((e) => !seen.has(e.id));
    if (filtered.length === 0) {
      return;
    }
    items.push({ label: title, kind: vscode.QuickPickItemKind.Separator });
    for (const ext of filtered) {
      seen.add(ext.id);
      const depNote =
        ext.dependents.length > 0
          ? ` · ${formatDependentNotice(ext.dependents)}`
          : '';
      items.push({
        label: ext.displayName,
        description: `${formatBytes(ext.diskBytes)} · ${ext.id}`,
        detail: `${ext.isDormant ? 'Confirmed Dormant' : ext.kind === 'theme' ? ext.declarativeLabel : ext.isEager ? `Always-On (${ext.eagerReasons.join(', ')})` : `Idle (Day ${ext.daysTracked + 1})`}${depNote}`,
        picked: preselect && ext.dependents.length === 0,
        ext,
      });
    }
  };

  addSection('Confirmed Dormant', summary.all.filter((e) => e.isDormant), true);
  addSection(
    'Unused Themes',
    summary.all.filter((e) => e.kind === 'theme' && !e.themeActive),
    false,
  );
  addSection('Always-On / Startup Risks', summary.all.filter((e) => e.kind === 'code' && e.isEager), false);
  addSection(
    'Idle / Tracking (Heaviest First)',
    summary.all
      .filter((e) => e.kind === 'code' && !e.isEager && !e.pinned && !e.isDormant && !e.isActiveNow)
      .sort((a, b) => b.diskBytes - a.diskBytes),
    false,
  );

  if (items.length === 0) {
    void vscode.window.showInformationMessage('ExtDiet: Nothing to clean right now — looking lean!');
    return;
  }

  const picked = await vscode.window.showQuickPick(items, {
    canPickMany: true,
    title: 'ExtDiet: Quick Clean Wizard',
    placeHolder: 'Select extensions to uninstall, disable via CLI, or pin',
    matchOnDescription: true,
    matchOnDetail: true,
  });

  const selected = (picked ?? []).map((p) => p.ext).filter((e): e is AuditedExtension => Boolean(e));
  if (selected.length === 0) {
    return;
  }

  const totalBytes = selected.reduce((sum, e) => sum + e.diskBytes, 0);
  const action = await vscode.window.showQuickPick(
    [
      {
        label: `$(trash) Uninstall ${selected.length} extension(s)`,
        description: `Reclaim ~${formatBytes(totalBytes)}`,
        value: 'uninstall' as const,
      },
      {
        label: `$(terminal) Copy combined disable CLI command`,
        description: `${detectCliBinary(vscode.env.appName)} --disable-extension ...`,
        value: 'cli' as const,
      },
      {
        label: `$(pin) Pin ${selected.length} extension(s) (Keep Forever)`,
        description: 'Exclude from future dormant alerts',
        value: 'pin' as const,
      },
    ],
    {
      title: `ExtDiet: Action for ${selected.length} selected (${formatBytes(totalBytes)})`,
      placeHolder: 'Choose what to do with selected extensions',
    },
  );

  if (!action) {
    return;
  }

  if (action.value === 'cli') {
    const result = buildDisableCliCommand(
      vscode.env.appName,
      selected.map((e) => e.id),
    );
    if (!result.command) {
      void vscode.window.showWarningMessage(
        'ExtDiet: Could not copy CLI command because selected extension ID(s) contain unsafe characters.',
      );
      return;
    }
    await vscode.env.clipboard.writeText(result.command);
    if (result.skipped.length > 0) {
      void vscode.window.showWarningMessage(
        `ExtDiet: Copied CLI command for ${result.validIds.length} extension(s). Skipped invalid ID(s): ${result.skipped.join(', ')}.`,
      );
    } else {
      void vscode.window.showInformationMessage(
        `ExtDiet: Copied CLI command for ${result.validIds.length} extension(s).`,
      );
    }
    return;
  }

  if (action.value === 'pin') {
    const count = await tracker.setPinnedBatch(
      selected.map((e) => e.id),
      true,
    );
    void vscode.window.showInformationMessage(`ExtDiet: Pinned ${count} extension(s).`);
    return;
  }

  const withDeps = selected.filter((e) => e.dependents.length > 0);
  const depNotice =
    withDeps.length > 0
      ? `\n\nDependency notice:\n${withDeps
          .map((e) => `• ${e.displayName}: ${formatDependentNotice(e.dependents)}`)
          .join('\n')}`
      : '';

  const confirmed = await vscode.window.showWarningMessage(
    `Uninstall ${selected.length} extension(s) to reclaim ~${formatBytes(totalBytes)}?${depNotice}`,
    { modal: true },
    'Uninstall All',
  );

  if (confirmed !== 'Uninstall All') {
    return;
  }

  let removed = 0;
  let reclaimedActualBytes = 0;
  const failed: string[] = [];

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'ExtDiet: Uninstalling selected extensions...',
      cancellable: false,
    },
    async (progress) => {
      for (const ext of selected) {
        progress.report({ message: ext.displayName, increment: 100 / selected.length });
        try {
          await vscode.commands.executeCommand('workbench.extensions.uninstallExtension', ext.id);
          await new Promise((resolve) => setTimeout(resolve, 100));
          if (vscode.extensions.getExtension(ext.id)) {
            failed.push(ext.id);
          } else {
            removed += 1;
            reclaimedActualBytes += ext.diskBytes;
            await tracker.recordExplicitUninstall(ext.id, ext.diskBytes);
          }
        } catch {
          failed.push(ext.id);
        }
      }
    },
  );

  if (failed.length > 0) {
    void vscode.window.showWarningMessage(
      `ExtDiet: Uninstalled ${removed}/${selected.length} (~${formatBytes(reclaimedActualBytes)} reclaimed). Not removed: ${failed.join(', ')}`,
    );
  } else {
    void vscode.window.showInformationMessage(
      `ExtDiet: Uninstalled ${removed} extension(s) (~${formatBytes(reclaimedActualBytes)} reclaimed).`,
    );
  }
}

export function registerActionCommands(
  context: vscode.ExtensionContext,
  tracker: ExtensionTracker,
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('extDiet.selectLens', async (presetLens?: FilterLens) => {
      if (
        presetLens === 'all' ||
        presetLens === 'heavy' ||
        presetLens === 'safe' ||
        presetLens === 'themes' ||
        presetLens === 'eager'
      ) {
        await tracker.setLens(presetLens);
        return;
      }
      await runLensPicker(tracker);
    }),

    vscode.commands.registerCommand('extDiet.quickClean', async () => {
      await runQuickCleanWizard(tracker);
    }),

    vscode.commands.registerCommand('extDiet.refresh', async () => {
      await tracker.ensureInitializedAndScan();
    }),

    vscode.commands.registerCommand('extDiet.forceRescan', async () => {
      const summary = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'ExtDiet: Recalculating disk sizes across installed extensions...',
          cancellable: false,
        },
        () => tracker.forceRescanDiskSizes(),
      );
      void vscode.window.showInformationMessage(
        `ExtDiet: Recalculated ${summary.totalExtensions} extensions (${formatBytes(summary.totalDiskBytes)} total).`,
      );
    }),

    vscode.commands.registerCommand('extDiet.toggleSort', async () => {
      const nextMode = await tracker.toggleSortMode();
      const label = nextMode === 'diskSize' ? 'Disk Size (largest first)' : 'Last Used (oldest first)';
      void vscode.window.showInformationMessage(`ExtDiet: Sorted by ${label}.`);
    }),

    vscode.commands.registerCommand('extDiet.focusView', async () => {
      await vscode.commands.executeCommand('workbench.view.extension.extDiet');
    }),

    vscode.commands.registerCommand('extDiet.openSettings', async () => {
      await vscode.commands.executeCommand('workbench.action.openSettings', '@ext:himanvic.ext-diet');
    }),

    vscode.commands.registerCommand(
      'extDiet.openExtension',
      async (node?: AuditTreeNode, filterIds?: string[]) => {
        const ext = await resolveTargetExtension(tracker, node, filterIds);
        if (!ext) {
          return;
        }
        await vscode.commands.executeCommand('extension.open', ext.id);
      },
    ),

    vscode.commands.registerCommand('extDiet.revealFolder', async (node?: AuditTreeNode) => {
      const ext = await resolveTargetExtension(tracker, node);
      if (!ext || !ext.extensionPath) {
        return;
      }
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(ext.extensionPath));
    }),

    vscode.commands.registerCommand('extDiet.uninstallExtension', async (node?: AuditTreeNode) => {
      const ext = await resolveTargetExtension(tracker, node);
      if (!ext) {
        return;
      }

      const depWarning = buildDependencyWarning(ext);
      const confirmation = await vscode.window.showWarningMessage(
        `Uninstall "${ext.displayName}" (${ext.id}, ${formatBytes(ext.diskBytes)})?${depWarning}`,
        { modal: true },
        'Uninstall',
      );

      if (confirmation !== 'Uninstall') {
        return;
      }

      try {
        await vscode.commands.executeCommand('workbench.extensions.uninstallExtension', ext.id);
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (vscode.extensions.getExtension(ext.id)) {
          void vscode.window.showWarningMessage(
            `ExtDiet: "${ext.displayName}" is still present (it may be managed by policy or require manual removal).`,
          );
          return;
        }
        await tracker.recordExplicitUninstall(ext.id, ext.diskBytes);
        void vscode.window.showInformationMessage(`ExtDiet: Uninstalled ${ext.displayName}.`);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(`ExtDiet: Failed to uninstall ${ext.id}: ${message}`);
      }
    }),

    vscode.commands.registerCommand('extDiet.pinExtension', async (node?: AuditTreeNode) => {
      const ext = await resolveTargetExtension(tracker, node);
      if (!ext) {
        return;
      }
      await tracker.setPinned(ext.id, true);
      void vscode.window.showInformationMessage(
        `ExtDiet: Pinned "${ext.displayName}" (moved to Pinned / Kept Forever).`,
      );
    }),

    vscode.commands.registerCommand('extDiet.unpinExtension', async (node?: AuditTreeNode) => {
      const ext = await resolveTargetExtension(tracker, node);
      if (!ext) {
        return;
      }
      await tracker.setPinned(ext.id, false);
      void vscode.window.showInformationMessage(`ExtDiet: Unpinned "${ext.displayName}".`);
    }),

    vscode.commands.registerCommand('extDiet.copyDisableCli', async (node?: AuditTreeNode) => {
      const ext = await resolveTargetExtension(tracker, node);
      if (!ext) {
        return;
      }
      const result = buildDisableCliCommand(vscode.env.appName, [ext.id]);
      if (!result.command) {
        void vscode.window.showWarningMessage(
          `ExtDiet: Refused to build CLI command because extension ID "${ext.id}" contains unsafe characters.`,
        );
        return;
      }
      await vscode.env.clipboard.writeText(result.command);
      void vscode.window.showInformationMessage(`Copied to clipboard: ${result.command}`);
    }),
  );
}
