import * as vscode from 'vscode';
import { formatBytes } from '../core/diskScanner';
import {
  EXTREME_WEIGHT_BYTES,
  getLensDisplayLabel,
  HEAVY_LENS_THRESHOLD_BYTES,
} from '../core/profiler';
import { escapeMarkdown } from '../core/reportBuilder';
import type { ExtensionTracker } from '../core/tracker';
import type { AuditBucketId, AuditedExtension, AuditSummary, DependentRef } from '../core/types';

function formatDependentLabel(dependents: readonly DependentRef[]): string {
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

interface BucketTreeNode {
  type: 'bucket';
  bucketId: AuditBucketId;
  label: string;
  description: string;
  defaultExpanded: boolean;
  items: AuditedExtension[];
}

interface ExtensionTreeNode {
  type: 'extension';
  bucketId: AuditBucketId;
  ext: AuditedExtension;
}

interface DetailTreeNode {
  type: 'detail';
  id: string;
  label: string;
  description: string;
  icon: vscode.ThemeIcon;
  tooltip?: string;
  command?: vscode.Command;
}

interface InfoTreeNode {
  type: 'info';
  label: string;
  description?: string;
}

export type AuditTreeNode = BucketTreeNode | ExtensionTreeNode | DetailTreeNode | InfoTreeNode;

export function buildProfilerDescription(summary: AuditSummary): string {
  const sortLabel = summary.sortBy === 'diskSize' ? 'Disk Size' : 'Last Used';
  if (summary.activeLens !== 'all') {
    return `Lens: ${getLensDisplayLabel(summary.activeLens)} · Sort: ${sortLabel}`;
  }
  return `Sort: ${sortLabel}`;
}

export function buildActivityBadge(
  summary: AuditSummary,
  enabled: boolean,
): vscode.ViewBadge | undefined {
  if (!enabled) {
    return undefined;
  }
  const dormantCount = summary.all.filter((e) => e.isDormant).length;
  const starCount = summary.all.filter((e) => e.eagerTier === 'startup').length;
  const actionable = dormantCount + starCount;
  if (actionable === 0) {
    return undefined;
  }

  const parts: string[] = [];
  if (dormantCount > 0) {
    parts.push(`${dormantCount} confirmed dormant`);
  }
  if (starCount > 0) {
    parts.push(`${starCount} high-risk (*) startup`);
  }
  return {
    value: actionable,
    tooltip: `ExtDiet: ${parts.join(', ')}`,
  };
}

/**
 * 100% Native VS Code TreeDataProvider (zero Webviews, classic semantic palette).
 * Uses compact 2-row inline expansion so multi-expanding extensions stays scannable.
 */
export class AuditTreeProvider implements vscode.TreeDataProvider<AuditTreeNode>, vscode.Disposable {
  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<AuditTreeNode | undefined>();
  readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;
  private readonly subscription: vscode.Disposable;

  constructor(private readonly tracker: ExtensionTracker) {
    this.subscription = this.tracker.onDidUpdate(() => {
      this.onDidChangeTreeDataEmitter.fire(undefined);
    });
  }

  getTreeItem(element: AuditTreeNode): vscode.TreeItem {
    if (element.type === 'info') {
      const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None);
      item.description = element.description;
      item.iconPath = new vscode.ThemeIcon('info');
      return item;
    }

    if (element.type === 'detail') {
      const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None);
      item.id = element.id;
      item.description = element.description;
      item.iconPath = element.icon;
      item.tooltip = element.tooltip;
      item.command = element.command;
      return item;
    }

    if (element.type === 'bucket') {
      const state = element.defaultExpanded
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.Collapsed;

      const item = new vscode.TreeItem(element.label, state);
      item.id = `bucket:${element.bucketId}`;
      item.description = element.description;
      item.iconPath = this.getBucketIcon(element.bucketId);
      return item;
    }

    return this.buildExtensionTreeItem(element);
  }

  async getChildren(element?: AuditTreeNode): Promise<AuditTreeNode[]> {
    let summary = this.tracker.getLatestSummary();
    if (!summary) {
      summary = await this.tracker.ensureInitializedAndScan();
    }

    if (!element) {
      return this.buildRootBuckets(summary);
    }

    if (element.type === 'bucket') {
      if (element.items.length === 0) {
        return [
          {
            type: 'info',
            label:
              summary.activeLens !== 'all'
                ? 'No matches under active Lens'
                : element.bucketId === 'dormant'
                  ? `None confirmed yet (${summary.dormantDaysSetting}d threshold)`
                  : 'None detected',
            description:
              summary.activeLens !== 'all'
                ? 'Click Filter icon to clear'
                : element.bucketId === 'dormant'
                  ? 'Tracking quietly'
                  : 'Looking clean',
          },
        ];
      }
      return element.items.map((ext) => ({
        type: 'extension',
        bucketId: element.bucketId,
        ext,
      }));
    }

    if (element.type === 'extension') {
      return this.buildCompactDetails(element, summary);
    }

    return [];
  }

  dispose(): void {
    this.subscription.dispose();
    this.onDidChangeTreeDataEmitter.dispose();
  }

  private buildRootBuckets(summary: AuditSummary): BucketTreeNode[] {
    const lensActive = summary.activeLens !== 'all';
    const eagerBytes = summary.eager.reduce((sum, e) => sum + e.diskBytes, 0);
    const startupCount = summary.eager.filter((e) => e.eagerTier === 'startup').length;
    const heavyweightBytes = summary.heavyweight.reduce((sum, e) => sum + e.diskBytes, 0);
    const idleBytes = summary.idle.reduce((sum, e) => sum + e.diskBytes, 0);
    const activeBytes = summary.active.reduce((sum, e) => sum + e.diskBytes, 0);
    const dormantVisibleBytes = summary.dormant.reduce((sum, e) => sum + e.diskBytes, 0);
    const unusedThemesCount = summary.declarative.filter(
      (e) => e.kind === 'theme' && !e.themeActive,
    ).length;

    const eagerDesc =
      startupCount > 0
        ? `${summary.eager.length} (${startupCount} high-risk *) · ${formatBytes(eagerBytes)}`
        : `${summary.eager.length} · ${formatBytes(eagerBytes)}`;

    const buckets: BucketTreeNode[] = [
      {
        type: 'bucket',
        bucketId: 'dormant',
        label: 'Confirmed Dormant',
        description:
          summary.dormant.length > 0
            ? `${summary.dormant.length} · ${formatBytes(dormantVisibleBytes)}`
            : `0 (needs ${summary.dormantDaysSetting}d)`,
        defaultExpanded: summary.dormant.length > 0,
        items: summary.dormant,
      },
      {
        type: 'bucket',
        bucketId: 'eager',
        label: 'Always-On / Startup Risks',
        description: eagerDesc,
        defaultExpanded: summary.eager.length > 0 && (lensActive || summary.dormant.length === 0),
        items: summary.eager,
      },
      {
        type: 'bucket',
        bucketId: 'heavyweight',
        label: 'Heavyweight / Disk Bloat',
        description: `${summary.heavyweight.length} · ${formatBytes(heavyweightBytes)}`,
        defaultExpanded: (lensActive || summary.dormant.length === 0) && summary.heavyweight.length > 0,
        items: summary.heavyweight,
      },
      {
        type: 'bucket',
        bucketId: 'idle',
        label: 'Idle / Tracking',
        description: `${summary.idle.length} · ${formatBytes(idleBytes)}`,
        defaultExpanded: false,
        items: summary.idle,
      },
      {
        type: 'bucket',
        bucketId: 'active',
        label: 'Active This Session',
        description: `${summary.active.length} · ${formatBytes(activeBytes)}`,
        defaultExpanded: false,
        items: summary.active,
      },
      {
        type: 'bucket',
        bucketId: 'declarative',
        label: 'Themes & Declarative',
        description:
          unusedThemesCount > 0
            ? `${summary.declarative.length} (${unusedThemesCount} unused themes)`
            : `${summary.declarative.length}`,
        defaultExpanded: summary.activeLens === 'themes',
        items: summary.declarative,
      },
    ];

    if (summary.pinned.length > 0) {
      const pinnedBytes = summary.pinned.reduce((sum, e) => sum + e.diskBytes, 0);
      buckets.push({
        type: 'bucket',
        bucketId: 'pinned',
        label: 'Pinned / Kept Forever',
        description: `${summary.pinned.length} · ${formatBytes(pinnedBytes)}`,
        defaultExpanded: false,
        items: summary.pinned,
      });
    }

    return buckets;
  }

  private buildExtensionTreeItem(node: ExtensionTreeNode): vscode.TreeItem {
    const { ext, bucketId } = node;
    const item = new vscode.TreeItem(ext.displayName, vscode.TreeItemCollapsibleState.Collapsed);

    item.id = `${bucketId}:${ext.id}`;
    item.contextValue = ext.pinned ? 'ext:pinned' : 'ext:unpinned';
    item.description = this.buildDescription(ext, bucketId);
    item.tooltip = this.buildTooltip(ext);
    item.iconPath = this.getExtensionIcon(ext, bucketId);

    return item;
  }

  /**
   * Compact 2-row inline inspector (keeps multi-expanded comparisons clean and readable).
   */
  private buildCompactDetails(node: ExtensionTreeNode, summary: AuditSummary): DetailTreeNode[] {
    const { ext, bucketId } = node;
    const prefix = `detail:${bucketId}:${ext.id}`;
    const sharePct =
      summary.totalDiskBytes > 0
        ? ((ext.diskBytes / summary.totalDiskBytes) * 100).toFixed(1)
        : '0.0';

    const activationBrief =
      ext.kind !== 'code'
        ? ext.declarativeLabel
        : ext.eagerTier === 'startup'
          ? `Startup (*) · ${ext.activationCount} session(s)`
          : ext.eagerTier === 'background'
            ? `Background · ${ext.activationCount} session(s)`
            : `Lazy · ${ext.activationCount} session(s) · ${this.formatIdleOrDormant(ext)}`;

    const isProtected = ext.dependents.length > 0;
    const safetyLabel = isProtected
      ? `Protected · ${formatDependentLabel(ext.dependents)}`
      : 'Safe to remove';

    return [
      {
        type: 'detail',
        id: `${prefix}:disk`,
        label: `${formatBytes(ext.diskBytes)} (${sharePct}%) · v${ext.version}`,
        description: 'Reveal folder',
        icon: new vscode.ThemeIcon('folder-opened', new vscode.ThemeColor('charts.blue')),
        tooltip: `Click to reveal ${ext.id} folder on disk`,
        command: {
          command: 'extDiet.revealFolder',
          title: 'Reveal Extension Folder on Disk',
          arguments: [node],
        },
      },
      {
        type: 'detail',
        id: `${prefix}:safety-usage`,
        label: safetyLabel,
        description: activationBrief,
        icon: new vscode.ThemeIcon(
          isProtected ? 'shield' : 'check',
          new vscode.ThemeColor(isProtected ? 'charts.orange' : 'charts.green'),
        ),
        tooltip:
          ext.lastActivatedAt !== null
            ? `${safetyLabel} — Last activated: ${new Date(ext.lastActivatedAt).toLocaleString()} (${ext.workspacesCount} workspace(s))`
            : `${safetyLabel} — ${activationBrief}`,
      },
    ];
  }

  private buildDescription(ext: AuditedExtension, bucketId: AuditBucketId): string {
    const summary = this.tracker.getLatestSummary();
    const size = formatBytes(ext.diskBytes);
    const depTag = ext.dependents.length > 0 ? ' · Dep' : '';
    const pinTag = ext.pinned && bucketId !== 'pinned' ? ' · Pinned' : '';

    if (bucketId === 'heavyweight') {
      const total = summary?.totalDiskBytes ?? 0;
      const pct = total > 0 ? ((ext.diskBytes / total) * 100).toFixed(1) : '0.0';
      return `${size} · ${pct}%${depTag}${pinTag}`;
    }

    if (bucketId === 'eager') {
      const tierLabel = ext.eagerTier === 'startup' ? 'Startup (*)' : 'Background';
      return `${tierLabel} · ${size}${depTag}${pinTag}`;
    }

    if (bucketId === 'declarative') {
      return `${ext.declarativeLabel} · ${size}${depTag}${pinTag}`;
    }

    if (bucketId === 'active') {
      return `Active · ${size}${depTag}${pinTag}`;
    }

    if (bucketId === 'pinned') {
      return `${size} · ${ext.kind}${depTag}`;
    }

    return `${this.formatIdleOrDormant(ext)} · ${size}${depTag}`;
  }

  private formatIdleOrDormant(ext: AuditedExtension): string {
    const summary = this.tracker.getLatestSummary();
    const threshold = summary?.dormantDaysSetting ?? 30;

    if (ext.lastActivatedAt === null) {
      if (ext.isDormant) {
        return `Never used (${ext.daysTracked}d)`;
      }
      const day = Math.min(ext.daysTracked + 1, threshold);
      return `Day ${day}/${threshold}`;
    }
    if (ext.daysSinceLastUse === 0) {
      return 'Used today';
    }
    return `Unused ${ext.daysSinceLastUse}d`;
  }

  private buildTooltip(ext: AuditedExtension): vscode.MarkdownString {
    const md = new vscode.MarkdownString();
    const safeName = escapeMarkdown(ext.displayName);
    const safeVersion = ext.version.replace(/[`\r\n]/g, '');
    const safeId = ext.id.replace(/[`\r\n]/g, '');
    md.appendMarkdown(`**${safeName}** \`v${safeVersion}\`\n\n`);
    md.appendMarkdown(`- **ID:** \`${safeId}\`\n`);
    md.appendMarkdown(`- **Disk Size:** ${formatBytes(ext.diskBytes)}\n`);

    const categoryText =
      ext.eagerTier === 'startup'
        ? `High-Risk Startup (\`${ext.eagerReasons.join(', ')}\`)`
        : ext.eagerTier === 'background'
          ? `Always-Loaded Background (\`${ext.eagerReasons.join(', ')}\`)`
          : ext.kind;
    md.appendMarkdown(`- **Category:** ${categoryText}\n`);

    if (ext.kind === 'code') {
      const lastUsed =
        ext.lastActivatedAt !== null
          ? new Date(ext.lastActivatedAt).toLocaleString()
          : `Not yet activated (Day ${ext.daysTracked + 1} of tracking)`;
      md.appendMarkdown(`- **Last Activated:** ${lastUsed}\n`);
      md.appendMarkdown(`- **Sessions Activated:** ${ext.activationCount}\n`);
      md.appendMarkdown(`- **Workspaces Seen:** ${ext.workspacesCount}\n`);
    } else {
      md.appendMarkdown(`- **Status:** ${escapeMarkdown(ext.declarativeLabel)}\n`);
    }

    if (ext.dependents.length > 0) {
      md.appendMarkdown(`- **Safety:** ${escapeMarkdown(formatDependentLabel(ext.dependents))}\n`);
    }

    if (ext.pinned) {
      md.appendMarkdown(`\n*Pinned (excluded from Dormant alerts)*`);
    }

    return md;
  }

  private getBucketIcon(bucketId: AuditBucketId): vscode.ThemeIcon {
    switch (bucketId) {
      case 'dormant':
        return new vscode.ThemeIcon('history', new vscode.ThemeColor('charts.orange'));
      case 'eager':
        return new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.yellow'));
      case 'heavyweight':
        return new vscode.ThemeIcon('database', new vscode.ThemeColor('charts.blue'));
      case 'idle':
        return new vscode.ThemeIcon('eye', new vscode.ThemeColor('charts.lines'));
      case 'active':
        return new vscode.ThemeIcon('pulse', new vscode.ThemeColor('charts.green'));
      case 'declarative':
        return new vscode.ThemeIcon('symbol-color', new vscode.ThemeColor('charts.purple'));
      case 'pinned':
        return new vscode.ThemeIcon('pinned', new vscode.ThemeColor('charts.foreground'));
    }
  }

  /**
   * Classic VS Code semantic icon palette (zero monochrome wall, works in Light/Dark/HC).
   */
  private getExtensionIcon(ext: AuditedExtension, bucketId: AuditBucketId): vscode.ThemeIcon {
    if (ext.pinned) {
      return new vscode.ThemeIcon('pinned', new vscode.ThemeColor('charts.foreground'));
    }
    if (ext.eagerTier === 'startup') {
      return new vscode.ThemeIcon('flame', new vscode.ThemeColor('charts.red'));
    }
    if (bucketId === 'eager' || ext.eagerTier === 'background') {
      return new vscode.ThemeIcon('zap', new vscode.ThemeColor('charts.yellow'));
    }
    if (bucketId === 'dormant' || ext.isDormant) {
      return new vscode.ThemeIcon('history', new vscode.ThemeColor('charts.orange'));
    }
    if (bucketId === 'active' || (ext.kind === 'code' && ext.isActiveNow)) {
      return new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('charts.green'));
    }
    if (ext.kind === 'theme') {
      return ext.themeActive
        ? new vscode.ThemeIcon('check', new vscode.ThemeColor('charts.green'))
        : new vscode.ThemeIcon('circle-slash', new vscode.ThemeColor('charts.orange'));
    }
    if (ext.kind === 'declarative') {
      return new vscode.ThemeIcon('package', new vscode.ThemeColor('charts.purple'));
    }
    // Weight-tiered semantic color for code extensions: Red (>=100 MB), Orange (>=20 MB), Blue (<20 MB)
    if (ext.diskBytes >= EXTREME_WEIGHT_BYTES) {
      return new vscode.ThemeIcon('extensions', new vscode.ThemeColor('charts.red'));
    }
    if (ext.diskBytes >= HEAVY_LENS_THRESHOLD_BYTES) {
      return new vscode.ThemeIcon('extensions', new vscode.ThemeColor('charts.orange'));
    }
    return new vscode.ThemeIcon('extensions', new vscode.ThemeColor('charts.blue'));
  }
}
