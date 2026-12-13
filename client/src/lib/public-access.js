const CHECK_MS = 5000
const TIMEOUT_MS = 15000

// Measure from when a check was sent. A delayed reply cannot grant extra time.
export function watchPublicAccess(socket, onExpired, onTimeout) {
  let stopped = false
  let deadline
  let lastCheck = 0
  function renew(sentAt) {
    if (stopped || sentAt < lastCheck) return
    lastCheck = sentAt
    clearTimeout(deadline)
    deadline = setTimeout(() => {
      stop()
      onTimeout()
    }, Math.max(0, sentAt + TIMEOUT_MS - Date.now()))
  }
  function check() {
    if (stopped || !socket.connected) return
    const sentAt = Date.now()
    socket.timeout(CHECK_MS).emit('public:check', (error, reply) => {
      if (stopped || error) return
      if (reply?.active === true) renew(sentAt)
      else if (reply?.active === false) {
        stop()
        onExpired({reason: 'ended'})
      }
    })
  }
  function stop() {
    stopped = true
    clearTimeout(deadline)
    clearInterval(interval)
    socket.off('connect', check)
  }
  const interval = setInterval(check, CHECK_MS)
  renew(Date.now())
  socket.on('connect', check)
  return stop
}
