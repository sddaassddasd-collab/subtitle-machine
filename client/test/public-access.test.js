import {test} from 'node:test'
import assert from 'node:assert/strict'
import {watchPublicAccess} from '../src/lib/public-access.js'

function fixture(t) {
  t.mock.timers.enable({apis: ['Date', 'setTimeout', 'setInterval'], now: 100000})
  const checks = [], actions = []
  const socket = {
    connected: true,
    on(event, cb) { if (event === 'connect') this.connect = cb },
    off() { this.connect = null },
    timeout() { return this },
    emit(event, cb) { assert.equal(event, 'public:check'); checks.push(cb) },
  }
  const stop = watchPublicAccess(socket, failure => actions.push(failure.reason), () => actions.push('timeout'))
  t.after(stop)
  socket.connect()
  checks.shift()(null, {active: true})
  return {socket, checks, actions, stop, tick: ms => t.mock.timers.tick(ms)}
}

test('only timely acknowledgements renew access and a lost connection clears the display after 15 seconds', t => {
  const {socket, checks, actions, tick} = fixture(t)
  tick(5000)
  checks.shift()(null, {active: true})
  tick(5000)
  const late = checks.shift()
  socket.connected = false
  tick(9999)
  assert.deepEqual(actions, [])
  tick(1)
  assert.deepEqual(actions, ['timeout'])
  late(null, {active: true})
  tick(20000)
  assert.deepEqual(actions, ['timeout'])
})

test('explicit denial expires immediately and stops polling', t => {
  const {checks, actions, tick} = fixture(t)
  tick(5000)
  checks.shift()(null, {active: false})
  assert.deepEqual(actions, ['ended'])
  tick(30000)
  assert.equal(checks.length, 0)
  assert.deepEqual(actions, ['ended'])
})

test('unmount cancels checks and ignores replies to outstanding requests', t => {
  const {checks, actions, stop, tick} = fixture(t)
  tick(5000)
  stop()
  checks.shift()(null, {active: false})
  tick(30000)
  assert.deepEqual(actions, [])
})
