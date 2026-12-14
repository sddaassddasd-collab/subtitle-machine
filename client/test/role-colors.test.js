import {test} from 'node:test'
import assert from 'node:assert/strict'
import {adjustBrightness, automaticRoleHex, blackContrast, normalizeHex, roleToColor} from '../src/lib/roleColors.js'
import {normalizeDisplayPayload} from '../src/lib/displayPayload.js'

test('color picker validates HEX, adjusts brightness and identifies low contrast on black', () => {
  assert.equal(normalizeHex('  ab12cd '), '#AB12CD')
  assert.equal(normalizeHex('#12345'), '')
  assert.equal(normalizeHex('rgb(255, 0, 0)'), '')
  assert.equal(adjustBrightness('#843212', 0), '#843212')
  assert.equal(adjustBrightness('#843212', -50), '#421909')
  assert.equal(adjustBrightness('#843212', 100), '#FFFFFF')
  assert.equal(adjustBrightness('#843212', -100), '#000000')
  assert.equal(blackContrast('#FFFFFF'), 21)
  assert.ok(blackContrast('#555555') < 4.5)
  assert.ok(blackContrast('#D88B99') > 4.5)
})

test('automatic and custom colors reach both the current line and follow window', () => {
  const role = '夏天'
  assert.equal(automaticRoleHex(role), '#9097D5')
  assert.equal(roleToColor(role, 'not-a-color'), roleToColor(role))
  assert.equal(roleToColor('', '#FF0000'), '')
  const line = {role, id: 'cue1', roleColor: '#88BBCC', text: '字幕'}
  const view = normalizeDisplayPayload({line, currentIndex: 0, cueWindow: {currentIndex: 0, lines: [line]}})
  for (const item of [view.line, view.cueWindow.lines[0]]) {
    assert.equal(roleToColor(item.role, item.roleColor), '#88BBCC')
  }
})
