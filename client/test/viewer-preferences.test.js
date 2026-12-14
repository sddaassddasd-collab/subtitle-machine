import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readPreference, savePreference, preferredMode} from '../src/lib/viewer-preferences.js'

test('explicit mode wins over stored preference, blocked storage remains usable', () => {
  const values = new Map()
  globalThis.window = {localStorage: {getItem: key => values.get(key), setItem: (key, value) => values.set(key, value)}}
  try {
    assert.equal(preferredMode(''), 'viewer')
    savePreference('viewer.mode', 'prompter')
    assert.equal(preferredMode(''), 'prompter')
    assert.equal(preferredMode('?mode=viewer'), 'viewer')
    Object.defineProperty(window, 'localStorage', {get() {throw new Error('blocked')}})
    savePreference('viewer.mode', 'viewer')
    assert.equal(readPreference('viewer.mode'), null)
    assert.equal(preferredMode('?mode=prompter'), 'prompter')
  } finally { delete globalThis.window }
})
