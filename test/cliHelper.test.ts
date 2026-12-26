import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  buildDisableCliCommand,
  detectCliBinary,
  isValidExtensionId,
} from '../src/core/cliHelper';

describe('cliHelper', () => {
  it('detects the correct CLI binary for supported editors', () => {
    assert.equal(detectCliBinary('Visual Studio Code'), 'code');
    assert.equal(detectCliBinary('Visual Studio Code - Insiders'), 'code-insiders');
    assert.equal(detectCliBinary('VSCodium'), 'codium');
    assert.equal(detectCliBinary('Cursor'), 'cursor');
    assert.equal(detectCliBinary('Windsurf'), 'windsurf');
  });

  it('validates safe extension IDs and rejects shell metacharacters', () => {
    assert.equal(isValidExtensionId('ms-python.python'), true);
    assert.equal(isValidExtensionId('PKief.material-icon-theme'), true);
    assert.equal(isValidExtensionId('pub.ext_name-1.2'), true);

    assert.equal(isValidExtensionId(''), false);
    assert.equal(isValidExtensionId('pub.foo; rm -rf /'), false);
    assert.equal(isValidExtensionId('pub.foo && calc'), false);
    assert.equal(isValidExtensionId('pub.$(whoami)'), false);
    assert.equal(isValidExtensionId('pub.`id`'), false);
    assert.equal(isValidExtensionId('pub..bad'), false);
    assert.equal(isValidExtensionId('no-dot-id'), false);
  });

  it('deduplicates case-insensitively and skips unsafe IDs', () => {
    const res = buildDisableCliCommand('VSCodium', [
      'ms-python.python',
      'MS-PYTHON.PYTHON',
      'evil.pkg;echo pwned',
      'esbenp.prettier-vscode',
    ]);

    assert.equal(
      res.command,
      'codium --disable-extension ms-python.python --disable-extension esbenp.prettier-vscode',
    );
    assert.deepEqual(res.validIds, ['ms-python.python', 'esbenp.prettier-vscode']);
    assert.deepEqual(res.skipped, ['evil.pkg;echo pwned']);

    const empty = buildDisableCliCommand('Code', ['bad;id']);
    assert.equal(empty.command, '');
    assert.equal(empty.skipped.length, 1);
  });
});
