import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  addUnwantedRecommendationsPreservingComments,
  parseJsoncObject,
  stripJsoncToJson,
} from '../src/core/jsoncHelper';

describe('jsoncHelper', () => {
  it('strips comments and trailing commas without corrupting string literals', () => {
    const raw = `{
      // line comment
      "note": "keep, ] and /* not a comment */ and // intact",
      "items": [
        "a",
        "b",
      ], /* block comment */
    }`;

    const parsed = parseJsoncObject(raw);
    assert.ok(parsed);
    assert.equal(parsed.note, 'keep, ] and /* not a comment */ and // intact');
    assert.deepEqual(parsed.items, ['a', 'b']);

    const stripped = stripJsoncToJson(raw);
    assert.ok(stripped.includes('"keep, ] and /* not a comment */ and // intact"'));
  });

  it('preserves comments when appending to an existing unwantedRecommendations array', () => {
    const raw = `{
  // Team recommendations
  "recommendations": [
    "esbenp.prettier-vscode"
  ],
  /* Do not recommend these here */
  "unwantedRecommendations": [
    "pub.existing",
  ]
}
`;
    const result = addUnwantedRecommendationsPreservingComments(raw, [
      'PUB.EXISTING',
      'pub.new-one',
    ]);
    assert.ok(result);
    assert.deepEqual(result.added, ['pub.new-one']);
    assert.ok(result.updatedText.includes('// Team recommendations'));
    assert.ok(result.updatedText.includes('/* Do not recommend these here */'));

    const reparsed = parseJsoncObject(result.updatedText);
    assert.deepEqual(reparsed?.unwantedRecommendations, ['pub.existing', 'pub.new-one']);
  });

  it('adds unwantedRecommendations cleanly when key is missing or file is empty', () => {
    const withRecs = `{
  // Keep this comment
  "recommendations": ["pub.keep"]
}`;
    const r1 = addUnwantedRecommendationsPreservingComments(withRecs, ['pub.drop']);
    assert.ok(r1);
    assert.ok(r1.updatedText.includes('// Keep this comment'));
    assert.deepEqual(parseJsoncObject(r1.updatedText)?.unwantedRecommendations, ['pub.drop']);

    const r2 = addUnwantedRecommendationsPreservingComments('   ', ['pub.first']);
    assert.ok(r2);
    assert.deepEqual(parseJsoncObject(r2.updatedText)?.unwantedRecommendations, ['pub.first']);

    assert.equal(addUnwantedRecommendationsPreservingComments('{ broken', ['pub.a']), null);
  });
});
