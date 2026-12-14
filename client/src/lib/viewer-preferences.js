// Only display preferences go here. Never persist public links or subtitle text.
export function readPreference(key) {
  try { return window.localStorage.getItem(key) } catch { return null }
}

export function savePreference(key, value) {
  try {
    if (value == null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, value)
  } catch { /* Private browsing may disallow persistent storage. */ }
}

export function preferredMode(search) {
  const explicit = new URLSearchParams(search).get('mode')
  return (explicit || readPreference('viewer.mode')) === 'prompter' ? 'prompter' : 'viewer'
}
