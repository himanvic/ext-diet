import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { mergeDatabases, UsageStorage } from '../src/core/storage';

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ext-diet-test-'));
  try {
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

describe('UsageStorage', () => {
  it('creates a clean v2 database and persists reclaimed counters atomically', async () => {
    await withTempDir(async (dir) => {
      const storage = new UsageStorage(dir, 50);
      const db = await storage.load();

      assert.equal(db.schemaVersion, 3);
      assert.equal(db.reclaimedBytes, 0);

      db.totalSessions = 3;
      db.reclaimedBytes = 20_480;
      db.reclaimedCount = 2;
      db.extensions['pub.demo'] = {
        displayName: 'Demo',
        version: '1.0.0',
        kind: 'code',
        isEager: false,
        firstSeenAt: 1000,
        lastActivatedAt: 2000,
        activationCount: 2,
        workspaces: ['a1b2c3d4'],
        diskBytes: 12345,
        diskScannedVersion: '1.0.0',
        pinned: true,
        pinnedUpdatedAt: 3000,
        missingSinceAt: null,
      };
      storage.markDirty();
      await storage.flushNow();
      storage.dispose();

      const reloaded = new UsageStorage(dir, 50);
      const loadedDb = await reloaded.load();
      assert.equal(loadedDb.totalSessions, 3);
      assert.equal(loadedDb.reclaimedBytes, 20_480);
      assert.equal(loadedDb.reclaimedCount, 2);
      assert.equal(loadedDb.extensions['pub.demo'].pinned, true);
      reloaded.dispose();
    });
  });

  it('migrates v1/v2 databases to v3 and deduplicates mixed-case extension IDs', async () => {
    await withTempDir(async (dir) => {
      const dbPath = path.join(dir, 'usage-db.json');
      await fs.writeFile(
        dbPath,
        JSON.stringify({
          schemaVersion: 1,
          trackingStartedAt: 5000,
          totalSessions: 4,
          extensions: {
            'MS-Python.Python': {
              displayName: 'Python',
              version: '2026.1.0',
              kind: 'code',
              isEager: false,
              firstSeenAt: 5000,
              lastActivatedAt: 6000,
              activationCount: 2,
              workspaces: ['abc12345'],
              diskBytes: 30_000_000,
              diskScannedVersion: '2026.1.0',
              pinned: false,
            },
            'ms-python.python': {
              displayName: 'Python',
              version: '2026.1.0',
              kind: 'code',
              isEager: false,
              firstSeenAt: 4000,
              lastActivatedAt: 8000,
              activationCount: 5,
              workspaces: ['def67890'],
              diskBytes: 30_000_000,
              diskScannedVersion: '2026.1.0',
              pinned: true,
              pinnedUpdatedAt: 9000,
            },
          },
        }),
        'utf8',
      );

      const storage = new UsageStorage(dir, 50);
      const db = await storage.load();
      storage.dispose();

      assert.equal(db.schemaVersion, 3);
      assert.equal(db.totalSessions, 4);
      assert.equal(db.reclaimedBytes, 0);
      assert.equal(Object.keys(db.extensions).length, 1);
      const merged = db.extensions['ms-python.python'];
      assert.equal(merged.firstSeenAt, 4000);
      assert.equal(merged.lastActivatedAt, 8000);
      assert.equal(merged.activationCount, 5);
      assert.equal(merged.pinned, true);
      assert.deepEqual(merged.workspaces.sort(), ['abc12345', 'def67890']);
    });
  });

  it('merges concurrent window updates deterministically without losing counters', () => {
    const disk = {
      schemaVersion: 3,
      trackingStartedAt: 1000,
      totalSessions: 5,
      reclaimedBytes: 100,
      reclaimedCount: 1,
      extensions: {
        'pub.alpha': {
          displayName: 'Alpha',
          version: '1.0.0',
          kind: 'code' as const,
          isEager: false,
          firstSeenAt: 1000,
          lastActivatedAt: 2000,
          activationCount: 3,
          workspaces: ['ws1'],
          diskBytes: 500,
          diskScannedVersion: '1.0.0',
          pinned: false,
          pinnedUpdatedAt: 10,
          missingSinceAt: null,
        },
      },
    };
    const local = {
      schemaVersion: 3,
      trackingStartedAt: 1500,
      totalSessions: 5,
      reclaimedBytes: 250,
      reclaimedCount: 1,
      extensions: {
        'pub.alpha': {
          displayName: 'Alpha',
          version: '1.0.0',
          kind: 'code' as const,
          isEager: false,
          firstSeenAt: 1500,
          lastActivatedAt: 4000,
          activationCount: 3,
          workspaces: ['ws2'],
          diskBytes: 500,
          diskScannedVersion: '1.0.0',
          pinned: true,
          pinnedUpdatedAt: 50,
          missingSinceAt: null,
        },
      },
    };

    const out = mergeDatabases(disk, local, {
      sessions: 1,
      reclaimedBytes: 250,
      reclaimedCount: 1,
      activations: new Map([['pub.alpha', 1]]),
    });

    assert.equal(out.trackingStartedAt, 1000);
    assert.equal(out.totalSessions, 6);
    assert.equal(out.reclaimedBytes, 350);
    assert.equal(out.reclaimedCount, 2);
    assert.equal(out.extensions['pub.alpha'].activationCount, 4);
    assert.equal(out.extensions['pub.alpha'].pinned, true);
    assert.deepEqual(out.extensions['pub.alpha'].workspaces.sort(), ['ws1', 'ws2']);
  });

  it('quarantines corrupt JSON and recovers cleanly without throwing', async () => {
    await withTempDir(async (dir) => {
      const dbPath = path.join(dir, 'usage-db.json');
      await fs.writeFile(dbPath, '{ broken json !!!', 'utf8');

      const storage = new UsageStorage(dir, 50);
      const db = await storage.load();
      await storage.flushNow();
      storage.dispose();

      assert.equal(db.schemaVersion, 3);
      assert.deepEqual(db.extensions, {});

      const files = await fs.readdir(dir);
      const quarantined = files.find((f) => f.startsWith('usage-db.corrupt.'));
      assert.ok(quarantined, 'Expected corrupt DB to be quarantined');
    });
  });
});
