import * as vscode from 'vscode';
import { formatBytes } from '../core/diskScanner';
import { escapeMarkdown } from '../core/reportBuilder';
import type { ExtensionTracker } from '../core/tracker';
import type { AuditSummary, ClutterHint, DietGrade } from '../core/types';

interface OverviewMetricNode {
  type: 'metric';
  id: string;
  label: string;
  description: string;
  icon: vscode.ThemeIcon;
  tooltip: vscode.MarkdownString;
  command?: vscode.Command;
}

interface OverviewHintsGroupNode {
  type: 'hintsGroup';
  hints: ClutterHint[];
}

interface OverviewHintNode {
  type: 'hint';
  hint: ClutterHint;
}

type OverviewTreeNode = OverviewMetricNode | OverviewHintsGroupNode | OverviewHintNode;

const MS_PER_DAY = 86_400_000;

function gradeColor(grade: DietGrade): vscode.ThemeColor {
  if (grade === 'A+' || grade === 'A') {
    return new vscode.ThemeColor('charts.green');
  }
  if (grade === 'B+' || grade === 'B') {
    return new vscode.ThemeColor('charts.blue');
  }
  if (grade === 'C') {
    return new vscode.ThemeColor('charts.yellow');
  }
  return new vscode.ThemeColor('charts.red');
}

/**
 * Compact 4-row native "Diet Overview" card (zero Webviews, no faded block bars).
 * Places key numbers in primary foreground labels for crisp contrast across all themes.
 */
export class OverviewTreeProvider implements vscode.TreeDataProvider<OverviewTreeNode>, vscode.Disposable {
  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<OverviewTreeNode | undefined>();
  readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;
  private readonly subscription: vscode.Disposable;

  constructor(private readonly tracker: ExtensionTracker) {
    this.subscription = this.tracker.onDidUpdate(() => {
      this.onDidChangeTreeDataEmitter.fire(undefined);
    });
  }

  getTreeItem(element: OverviewTreeNode): vscode.TreeItem {
    if (element.type === 'metric') {
      const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None);
      item.id = element.id;
      item.description = element.description;
      item.iconPath = element.icon;
      item.tooltip = element.tooltip;
      item.command = element.command;
      return item;
    }

    if (element.type === 'hintsGroup') {
      const state =
        element.hints.length > 0
          ? vscode.TreeItemCollapsibleState.Collapsed
          : vscode.TreeItemCollapsibleState.None;
      const item = new vscode.TreeItem('Clutter Hints', state);
      item.id = 'overview:hints';
      item.description =
        element.hints.length > 0
          ? `${element.hints.length} local insight${element.hints.length > 1 ? 's' : ''}`
          : 'All clear';
      item.iconPath = new vscode.ThemeIcon(
        element.hints.length > 0 ? 'lightbulb' : 'pass-filled',
        new vscode.ThemeColor(element.hints.length > 0 ? 'charts.yellow' : 'charts.green'),
      );
      return item;
    }

    const item = new vscode.TreeItem(element.hint.label, vscode.TreeItemCollapsibleState.None);
    item.id = `overview:${element.hint.id}`;
    item.description = element.hint.summary;
    item.iconPath = new vscode.ThemeIcon('info', new vscode.ThemeColor('charts.blue'));
    const md = new vscode.MarkdownString();
    md.appendMarkdown(`**${escapeMarkdown(element.hint.label)}**\n\n${escapeMarkdown(element.hint.detail)}`);
    if (element.hint.kind === 'themes') {
      md.appendMarkdown('\n\n*Click to filter profiler to Unused Themes*');
      item.command = {
        command: 'extDiet.selectLens',
        title: 'Filter to Unused Themes',
        arguments: ['themes'],
      };
    } else if (element.hint.extensionIds.length > 0) {
      md.appendMarkdown('\n\n*Click to inspect matching extensions*');
      item.command = {
        command: 'extDiet.openExtension',
        title: 'Inspect Matching Extensions',
        arguments: [undefined, element.hint.extensionIds],
      };
    }
    item.tooltip = md;
    return item;
  }

  async getChildren(element?: OverviewTreeNode): Promise<OverviewTreeNode[]> {
    let summary = this.tracker.getLatestSummary();
    if (!summary) {
      summary = await this.tracker.ensureInitializedAndScan();
    }

    if (!element) {
      return this.buildOverviewRows(summary);
    }

    if (element.type === 'hintsGroup') {
      return element.hints.map((hint) => ({ type: 'hint', hint }));
    }

    return [];
  }

  dispose(): void {
    this.subscription.dispose();
    this.onDidChangeTreeDataEmitter.dispose();
  }

  private buildOverviewRows(summary: AuditSummary): OverviewTreeNode[] {
    // Row 1: Diet Grade + Total Footprint
    const gradeMd = new vscode.MarkdownString();
    gradeMd.appendMarkdown(
      `**Diet Score: ${summary.dietScore.grade} (${summary.dietScore.score}/100)**\n\n${summary.dietScore.headline}\n\n`,
    );
    for (const factor of summary.dietScore.factors) {
      gradeMd.appendMarkdown(`- ${factor}\n`);
    }
    gradeMd.appendMarkdown(`\n*Click to export Markdown / JSON report*`);

    const row1: OverviewMetricNode = {
      type: 'metric',
      id: 'overview:grade',
      label: `Grade ${summary.dietScore.grade} (${summary.dietScore.score}/100)`,
      description: `${summary.totalExtensions} ext · ${formatBytes(summary.totalDiskBytes)}`,
      icon: new vscode.ThemeIcon('dashboard', gradeColor(summary.dietScore.grade)),
      tooltip: gradeMd,
      command: {
        command: 'extDiet.exportReport',
        title: 'Export Audit Report',
      },
    };

    // Row 2: Top-3 Disk Share + Startup Breakdown
    const top3 = [...summary.all].sort((a, b) => b.diskBytes - a.diskBytes).slice(0, 3);
    const top3Bytes = top3.reduce((sum, e) => sum + e.diskBytes, 0);
    const top3Pct = summary.totalDiskBytes > 0 ? Math.round((top3Bytes / summary.totalDiskBytes) * 100) : 0;
    const starCount = summary.all.filter((e) => e.eagerTier === 'startup').length;
    const bgCount = summary.all.filter((e) => e.eagerTier === 'background').length;

    const top3Md = new vscode.MarkdownString();
    top3Md.appendMarkdown(`**Top 3 Extensions (${top3Pct}% · ${formatBytes(top3Bytes)})**\n\n`);
    for (const ext of top3) {
      const share =
        summary.totalDiskBytes > 0 ? ((ext.diskBytes / summary.totalDiskBytes) * 100).toFixed(1) : '0.0';
      top3Md.appendMarkdown(`- **${escapeMarkdown(ext.displayName)}:** ${formatBytes(ext.diskBytes)} (${share}%)\n`);
    }
    top3Md.appendMarkdown(
      `\n**Startup Profile:** ${starCount} High-Risk (\`*\`) · ${bgCount} Background (\`onStartupFinished\`)`,
    );

    const row2: OverviewMetricNode = {
      type: 'metric',
      id: 'overview:weight-startup',
      label: `Top 3 Share: ${top3Pct}% (${formatBytes(top3Bytes)})`,
      description: `${starCount} * Startup · ${bgCount} Background`,
      icon: new vscode.ThemeIcon(
        starCount > 0 ? 'flame' : 'zap',
        new vscode.ThemeColor(starCount > 0 ? 'charts.red' : bgCount > 0 ? 'charts.yellow' : 'charts.green'),
      ),
      tooltip: top3Md,
    };

    // Row 3: Tracking Window + Cumulative Reclaimed Space
    const trackingDay = Math.max(
      1,
      Math.floor(Math.max(0, summary.snapshotAt - summary.trackingStartedAt) / MS_PER_DAY) + 1,
    );
    const activeCount = summary.all.filter((e) => e.kind === 'code' && !e.isEager && e.isActiveNow).length;
    const dormantCount = summary.all.filter((e) => e.isDormant).length;
    const idleCount = summary.all.filter(
      (e) => e.kind === 'code' && !e.isEager && !e.pinned && !e.isDormant && !e.isActiveNow,
    ).length;

    const trackMd = new vscode.MarkdownString();
    trackMd.appendMarkdown(
      `**Usage Tracking & Cleanup**\n\n- **Window:** Day ${trackingDay} of ${summary.dormantDaysSetting} (${summary.totalSessions} session${summary.totalSessions === 1 ? '' : 's'})\n- **Active:** ${activeCount} · **Idle:** ${idleCount} · **Confirmed Dormant:** ${dormantCount}\n- **Space Reclaimed:** ${formatBytes(summary.reclaimedBytes)} (${summary.reclaimedCount} removal${summary.reclaimedCount === 1 ? '' : 's'})`,
    );

    const reclaimedDesc =
      summary.reclaimedCount > 0
        ? `${formatBytes(summary.reclaimedBytes)} freed (${summary.reclaimedCount})`
        : '0 B reclaimed';

    const row3: OverviewMetricNode = {
      type: 'metric',
      id: 'overview:tracking',
      label: `Day ${trackingDay}/${summary.dormantDaysSetting} · ${activeCount} Active · ${dormantCount} Dormant`,
      description: reclaimedDesc,
      icon: new vscode.ThemeIcon('pulse', new vscode.ThemeColor('charts.green')),
      tooltip: trackMd,
    };

    // Row 4: Collapsible Local Clutter Hints
    const row4: OverviewHintsGroupNode = {
      type: 'hintsGroup',
      hints: summary.clutterHints,
    };

    return [row1, row2, row3, row4];
  }
}
