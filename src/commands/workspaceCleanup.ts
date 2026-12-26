import * as vscode from 'vscode';
import { formatBytes } from '../core/diskScanner';
import {
  addUnwantedRecommendationsPreservingComments,
  parseJsoncObject,
} from '../core/jsoncHelper';
import type { ExtensionTracker } from '../core/tracker';

export function registerWorkspaceCleanupCommand(
  context: vscode.ExtensionContext,
  tracker: ExtensionTracker,
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('extDiet.workspaceCleanup', async () => {
      const folders = vscode.workspace.workspaceFolders;
      if (!folders || folders.length === 0) {
        void vscode.window.showInformationMessage(
          'ExtDiet: Open a workspace folder first to configure workspace-specific unwanted recommendations.',
        );
        return;
      }

      let targetFolder = folders[0];
      if (folders.length > 1) {
        const pickedFolder = await vscode.window.showQuickPick(
          folders.map((f) => ({ label: f.name, description: f.uri.fsPath, folder: f })),
          { placeHolder: 'Select workspace folder for .vscode/extensions.json' },
        );
        if (!pickedFolder) {
          return;
        }
        targetFolder = pickedFolder.folder;
      }

      const vscodeDirUri = vscode.Uri.joinPath(targetFolder.uri, '.vscode');
      const extJsonUri = vscode.Uri.joinPath(vscodeDirUri, 'extensions.json');

      let existingRaw = '';
      let existingData: Record<string, unknown> = {};
      try {
        const bytes = await vscode.workspace.fs.readFile(extJsonUri);
        existingRaw = Buffer.from(bytes).toString('utf8');
        const parsed = parseJsoncObject(existingRaw);
        if (!parsed) {
          void vscode.window.showErrorMessage(
            'ExtDiet: Existing .vscode/extensions.json could not be parsed safely. Please check its JSON syntax.',
          );
          return;
        }
        existingData = parsed;
      } catch (err: unknown) {
        if (err instanceof vscode.FileSystemError && err.code === 'FileNotFound') {
          existingRaw = '';
        } else {
          const message = err instanceof Error ? err.message : String(err);
          void vscode.window.showErrorMessage(
            `ExtDiet: Unable to read .vscode/extensions.json (${message}).`,
          );
          return;
        }
      }

      const existingUnwanted = new Set<string>(
        Array.isArray(existingData.unwantedRecommendations)
          ? existingData.unwantedRecommendations
              .filter((x): x is string => typeof x === 'string')
              .map((x) => x.toLowerCase())
          : [],
      );

      const summary = tracker.getLatestSummary() ?? (await tracker.ensureInitializedAndScan());
      const candidates = [...summary.all]
        .sort((a, b) => b.diskBytes - a.diskBytes)
        .filter(
          (e) =>
            e.kind === 'code' &&
            !e.isActiveNow &&
            !e.pinned &&
            !existingUnwanted.has(e.id.toLowerCase()),
        );

      if (candidates.length === 0) {
        void vscode.window.showInformationMessage(
          'ExtDiet: No inactive code extensions left to mark for this workspace.',
        );
        return;
      }

      const picked = await vscode.window.showQuickPick(
        candidates.map((ext) => ({
          label: ext.displayName,
          description: `${formatBytes(ext.diskBytes)} · ${ext.id}`,
          detail: ext.isDormant
            ? 'Confirmed Dormant'
            : ext.isEager
              ? `Always-On (${ext.eagerReasons.join(', ')})`
              : 'Inactive in this workspace',
          ext,
        })),
        {
          canPickMany: true,
          title: `ExtDiet: Mark Unused in "${targetFolder.name}"`,
          placeHolder: 'Select extensions to add to .vscode/extensions.json (unwantedRecommendations)',
          matchOnDescription: true,
        },
      );

      if (!picked || picked.length === 0) {
        return;
      }

      const idsToAdd = picked.map((item) => item.ext.id);
      const result = addUnwantedRecommendationsPreservingComments(existingRaw, idsToAdd);

      let nextContent: string;
      let addedCount: number;
      if (result) {
        nextContent = result.updatedText;
        addedCount = result.added.length;
      } else {
        // Fallback if existing unwantedRecommendations value was non-array.
        const merged = Array.isArray(existingData.unwantedRecommendations)
          ? existingData.unwantedRecommendations.filter((x): x is string => typeof x === 'string')
          : [];
        addedCount = 0;
        for (const id of idsToAdd) {
          if (!existingUnwanted.has(id.toLowerCase())) {
            merged.push(id);
            existingUnwanted.add(id.toLowerCase());
            addedCount += 1;
          }
        }
        existingData.unwantedRecommendations = merged;
        nextContent = `${JSON.stringify(existingData, null, 2)}\n`;
      }

      try {
        await vscode.workspace.fs.createDirectory(vscodeDirUri);
        await vscode.workspace.fs.writeFile(extJsonUri, Buffer.from(nextContent, 'utf8'));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(
          `ExtDiet: Failed to update .vscode/extensions.json (${message}).`,
        );
        return;
      }

      const doc = await vscode.workspace.openTextDocument(extJsonUri);
      await vscode.window.showTextDocument(doc, { preview: false });

      void vscode.window.showInformationMessage(
        `ExtDiet: Added ${addedCount} extension(s) to .vscode/extensions.json.`,
      );
    }),
  );
}
