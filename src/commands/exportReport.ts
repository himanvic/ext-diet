import * as vscode from 'vscode';
import { buildJsonReport, buildMarkdownReport } from '../core/reportBuilder';
import type { ExtensionTracker } from '../core/tracker';

/**
 * Exports a privacy-safe audit report in Markdown or JSON format directly
 * into a new editor tab.
 */
export function registerExportCommand(
  context: vscode.ExtensionContext,
  tracker: ExtensionTracker,
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('extDiet.exportReport', async () => {
      const format = await vscode.window.showQuickPick(
        [
          {
            label: '$(markdown) Markdown (.md)',
            description: 'Opens formatted tables in a new editor tab',
            value: 'markdown' as const,
          },
          {
            label: '$(json) JSON (.json)',
            description: 'Structured machine-readable summary in a new tab',
            value: 'json' as const,
          },
        ],
        {
          title: 'ExtDiet: Export Audit Report',
          placeHolder: 'Choose audit report format',
        },
      );

      if (!format) {
        return;
      }

      const summary = tracker.getLatestSummary() ?? (await tracker.ensureInitializedAndScan());
      const { dormantDays } = tracker.getSettings();

      const content =
        format.value === 'markdown'
          ? buildMarkdownReport(summary, dormantDays)
          : buildJsonReport(summary, dormantDays);

      const doc = await vscode.workspace.openTextDocument({
        language: format.value,
        content,
      });

      await vscode.window.showTextDocument(doc, { preview: false });
    }),
  );
}
