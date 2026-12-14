// Each queued store write is a complete snapshot. Never retry an old snapshot
// over a more recent edit. Only the latest write may change the status.
function createSessionWrites({notify, write, isCurrent, retryMs = 3000}) {
  const states = new WeakMap();
  function status(session) {
    return states.get(session)?.status || 'saved';
  }
  function begin(session) {
    const previous = states.get(session);
    clearTimeout(previous?.timer);
    const state = {status: 'saving'};
    states.set(session, state);
    if (previous?.status !== 'saving') notify(session, 'saving');
    return state;
  }
  async function save(session, {throwOnError = false} = {}) {
    const state = begin(session);
    const latest = () => states.get(session) === state && isCurrent(session);
    try {
      await write();
      if (latest()) {
        state.status = 'saved';
        notify(session, state.status);
      }
    } catch (error) {
      if (latest()) {
        state.status = 'error';
        notify(session, state.status);
        state.timer = setTimeout(() => { if (latest()) void save(session); }, retryMs);
        state.timer.unref?.();
      }
      if (throwOnError) throw error;
      console.error('Failed to persist session:', error);
    }
  }
  return {save, status, begin};
}

module.exports = {createSessionWrites};
