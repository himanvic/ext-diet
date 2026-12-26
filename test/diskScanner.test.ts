import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  computeDirectorySize,
  computeDirectorySizeBytes,
  formatBytes,
  mapWithConcurrency,
} from '../src/core/diskScanner';

describe('diskScanner', () => {
  it('sums nested file sizes and flags missing paths with hadErrors', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ext-diet-disk-'));
    try {
      const sub = path.join(dir, 'nested');
      await fs.mkdir(sub, { recursive: true });
      await fs.writeFile(path.join(dir, 'a.bin'), Buffer.alloc(1024));
      await fs.writeFile(path.join(sub, 'b.bin'), Buffer.alloc(2048));

      const ok = await computeDirectorySize(dir);
      assert.equal(ok.bytes, 3072);
      assert.equal(ok.hadErrors, false);

      const missing = await computeDirectorySize(path.join(dir, 'does-not-exist'));
      assert.equal(missing.bytes, 0);
      assert.equal(missing.hadErrors, true);

      assert.equal(await computeDirectorySizeBytes(dir), 3072);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('runs bounded concurrency workers while preserving input order', async () => {
    let active = 0;
    let peak = 0;
    const nums = [1, 2, 3, 4, 5, 6, 7];

    const out = await mapWithConcurrency(nums, 3, async (n) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      return n * 10;
    });

    assert.deepEqual(out, [10, 20, 30, 40, 50, 60, 70]);
    assert.ok(peak <= 3, `Expected peak concurrency <= 3, got ${peak}`);
  });

  it('formats byte sizes cleanly across units', () => {
    assert.equal(formatBytes(0), '0 B');
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(2048), '2 KB');
    assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
  });
});
