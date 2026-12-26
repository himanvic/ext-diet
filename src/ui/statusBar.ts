import * as vscode from 'vscode';
import { formatBytes } from '../core/diskScanner';
import type { ExtensionTracker } from '../core/tracker';
import type { AuditSummary } from '../core/types';

export class AuditStatusBar implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly subscription: vscode.Disposable;

  constructor(private readonly tracker: ExtensionTracker) {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
    this.item.command = 'extDiet.focusView';
    this.item.name = 'ExtDiet Unused Extensions';

    this.subscription = this.tracker.onDidUpdate((summary) => {
      this.update(summary);
    });
  }

  private update(summary: AuditSummary): void {
    const settings = this.tracker.getSettings();
    const dormantCount = summary.all.filter((e) => e.isDormant).length;

    if (!settings.showStatusBar || dormantCount < settings.statusBarThreshold) {
      this.item.hide();
      return;
    }

    this.item.text = `$(trash) ${dormantCount} unused (${formatBytes(summary.dormantBytes)})`;
    this.item.tooltip = `ExtDiet: ${dormantCount} confirmed dormant extension(s) using ${formatBytes(summary.dormantBytes)}. Click to inspect.`;
    this.item.show();
  }

  dispose(): void {
    this.subscription.dispose();
    this.item.dispose();
  }
}
