import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { registerActionCommands } from './commands/actions';
import { registerExportCommand } from './commands/exportReport';
import { registerWorkspaceCleanupCommand } from './commands/workspaceCleanup';
import { ExtensionTracker } from './core/tracker';
import {
  AuditTreeProvider,
  buildActivityBadge,
  buildProfilerDescription,
} from './ui/auditTreeProvider';
import { OverviewTreeProvider } from './ui/overviewTreeProvider';
import { AuditStatusBar } from './ui/statusBar';

const WORKSPACE_SALT_KEY = 'extDiet.workspaceHashSalt';

let activeTracker: ExtensionTracker | null = null;

export function activate(context: vscode.ExtensionContext): void {
  let salt = context.globalState.get<string>(WORKSPACE_SALT_KEY);
  if (!salt) {
    salt = crypto.randomBytes(16).toString('hex');
    void context.globalState.update(WORKSPACE_SALT_KEY, salt);
  }

  const outputChannel = vscode.window.createOutputChannel('ExtDiet');
  const tracker = new ExtensionTracker(context.globalStorageUri.fsPath, {
    workspaceHashSalt: salt,
    outputChannel,
  });
  activeTracker = tracker;

  const overviewProvider = new OverviewTreeProvider(tracker);
  const auditProvider = new AuditTreeProvider(tracker);
  const statusBar = new AuditStatusBar(tracker);

  const overviewView = vscode.window.createTreeView('extDiet.overviewView', {
    treeDataProvider: overviewProvider,
    showCollapseAll: false,
  });

  const auditView = vscode.window.createTreeView('extDiet.auditView', {
    treeDataProvider: auditProvider,
    showCollapseAll: true,
  });

  const viewSyncSubscription = tracker.onDidUpdate((summary) => {
    auditView.description = buildProfilerDescription(summary);
    auditView.badge = buildActivityBadge(summary, tracker.getSettings().showActivityBadge);
  });

  registerActionCommands(context, tracker);
  registerExportCommand(context, tracker);
  registerWorkspaceCleanupCommand(context, tracker);

  context.subscriptions.push(
    outputChannel,
    tracker,
    overviewProvider,
    auditProvider,
    statusBar,
    overviewView,
    auditView,
    viewSyncSubscription,
  );

  tracker.start();
}

export async function deactivate(): Promise<void> {
  if (activeTracker) {
    const tracker = activeTracker;
    activeTracker = null;
    await tracker.disposeAndFlush();
  }
}
