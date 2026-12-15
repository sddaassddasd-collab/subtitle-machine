const {test} = require('node:test');
const assert = require('node:assert/strict');
const {cueDelta, createViewerIndex} = require('../src/viewer-delivery');

function frame(index, revision, total = 20) {
  const startIndex = Math.max(0, index - 2);
  const lines = Array.from({length: total}, (_, i) => ({id: 'line'+i, text: '台詞'+i, type: i === 2 ? 'direction' : 'dialogue'}));
  const line = lines[index];
  return {sessionId: 'show', viewerRevision: revision, currentIndex: index, displayEnabled: true,
    text: line.type === 'direction' ? '' : line.text, line, source: 'script',
    musicActive: index === 2, musicText: index === 2 ? '音樂' : '', autoFollowDecision: null,
    cueWindow: {cellId: 'scene', startIndex, currentIndex: index, total, lines: lines.slice(startIndex, index+7)}};
}

test('client reconstructs sequential, reverse and edge updates, including stage directions', async () => {
  const {applyCueDelta} = await import('../../client/src/lib/cue-delta.js');
  for (let index = 0; index < 20; index++) {
    for (const target of [index - 1, index + 1]) {
      if (target < 0 || target > 19) continue;
      const before = frame(index, 100), next = frame(target, 101);
      const patch = JSON.parse(JSON.stringify(cueDelta(before, next)));
      assert.ok(patch.added.length <= 1);
      assert.deepEqual(applyCueDelta(before, patch), next);
      assert.equal(applyCueDelta(next, patch), null);
      assert.equal(applyCueDelta(before, {...patch, base: 99}), null);
      assert.equal(applyCueDelta(before, {...patch, cellId: 'another'}), null);
    }
  }
});

test('edits, jumps, source and setting changes require a new snapshot', () => {
  const before = frame(5, 1), next = frame(6, 2);
  for (const changed of [frame(10, 2), frame(6, 2, 21), {...next, displayEnabled: false},
    {...next, source: 'waiting'}, {...next, source: 'transcription'}, {...next, roleColorEnabled: false},
    {...next, defaultLanguageId: 'fr'}]) assert.equal(cueDelta(before, changed), null);
  next.cueWindow.lines[1].text = 'changed';
  assert.equal(cueDelta(before, next), null);
});

test('cached token lookup rechecks the current scene, rotation, removal and deletion', () => {
  const scene = {id: 'one', viewerToken: 'old'}, session = {id: 's', cells: [scene], viewerToken: 'shared'};
  const sessions = new Map([['s',session]]);
  const index = createViewerIndex(sessions, show => show.cells.at(-1));
  assert.equal(index.find('old').cell, scene);
  assert.equal(index.find('shared').cell, scene);
  session.cells = [{id: 'two', viewerToken: 'new'}];
  assert.equal(index.find('old'), null);
  assert.equal(index.find('shared').cell.id, 'two');
  assert.equal(index.find('new').cell.id, 'two');
  session.cells[0].viewerToken = 'rotated';
  assert.equal(index.find('new'), null);
  sessions.clear();
  assert.equal(index.find('shared'), null);
});
