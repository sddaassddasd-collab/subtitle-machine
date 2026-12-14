import {test} from 'node:test'
import assert from 'node:assert/strict'
import {PublicDisplayGate, publicViewMode} from '../src/lib/public-display.js'
import {normalizeDisplayPayload, roleToColor} from '../src/lib/displayPayload.js'

test('muted role colors preserve existing hues and compensate for brightness on black', () => {
  assert.equal(roleToColor(''), '')
  assert.equal(roleToColor(undefined), '')
  assert.equal(roleToColor('爸爸'), 'hsl(40deg 45% 59%)')
  assert.equal(roleToColor('夏天'), 'hsl(234deg 45% 70%)')
  // Keep the existing blue-violet to teal mapping.
  assert.equal(roleToColor('妹妹'), 'hsl(172deg 45% 55%)')
})

test('ordinary links always default to viewer; only explicit mode selects prompter', () => {
  assert.equal(publicViewMode(''), 'viewer')
  assert.equal(publicViewMode('?mode=other'), 'viewer')
  assert.equal(publicViewMode('?mode=prompter'), 'prompter')
})

test('live patch epochs fence old HTTP responses while allowing the matching full source-change payload', () => {
  const gate = new PublicDisplayGate()
  const payload = viewerRevision => ({sessionId: 'show', viewerRevision})
  assert.equal(gate.accepts(payload(10)), true)
  assert.equal(gate.notePatch(payload(12)), true)
  assert.equal(gate.accepts(payload(11)), false)
  assert.equal(gate.accepts(payload(12)), true)
  assert.equal(gate.accepts(payload(13)), true)
  assert.equal(gate.notePatch(payload(12)), false)
  assert.equal(gate.notePatch({sessionId: 'other', viewerRevision: 14}), false)
})

test('switching modes accepts the same cue revision but rejects late recovery responses and older cues', () => {
  const gate = new PublicDisplayGate()
  const cue = revision => ({sessionId: 'show', viewerRevision: revision})
  assert.equal(gate.accepts(cue(10)), true)
  assert.equal(gate.accepts(cue(10)), false)
  const oldGeneration = gate.generation
  gate.select('prompter')
  assert.equal(gate.accepts(cue(11), 'viewer', oldGeneration), false)
  assert.equal(gate.accepts(cue(10), 'prompter'), true)
  assert.equal(gate.accepts(cue(12), 'prompter'), true)
  assert.equal(gate.accepts(cue(11), 'prompter'), false)
  gate.select('viewer')
  assert.equal(gate.accepts(cue(12), 'viewer', oldGeneration), false)
  assert.equal(gate.accepts(cue(12), 'viewer'), true)
  assert.equal(gate.accepts(cue(13), 'prompter'), false)
  gate.reset()
  assert.equal(gate.accepts(cue(12)), true)
})

test('nearby context must contain the current cue and disappears when hidden, live or waiting', () => {
  const lines = [2,3,4,5,6,7,8,9,10].map(i => ({id: 'cue-' + i, text: '台詞' + i}))
  const payload = {source: 'script', currentIndex: 4, line: lines[2], cueWindow: {cellId: 'scene', startIndex: 2, currentIndex: 4, total: 1000, lines}}
  const normalized = normalizeDisplayPayload(payload)
  assert.equal(normalized.currentIndex, 4)
  assert.equal(normalized.cueWindow.cellId, 'scene')
  assert.equal(normalized.cueWindow.lines[2].id, 'cue-4')
  assert.equal(normalized.cueWindow.lines.length, 9)
  assert.equal(normalized.cueWindow.lines.at(-1).id, 'cue-10')
  assert.equal(normalized.lines.length, 0)
  for (const source of ['waiting', 'hidden', 'transcription']) assert.equal(normalizeDisplayPayload({...payload, source}).cueWindow, null)
  assert.equal(normalizeDisplayPayload({...payload, displayEnabled: false}).cueWindow, null)
  assert.equal(normalizeDisplayPayload({...payload, line: {id: 'wrong'}}).cueWindow, null)
  assert.equal(normalizeDisplayPayload({...payload, currentIndex: 20}).cueWindow, null)
  assert.equal(normalizeDisplayPayload({...payload, cueWindow: {...payload.cueWindow, currentIndex: 5}}).cueWindow, null)
})
