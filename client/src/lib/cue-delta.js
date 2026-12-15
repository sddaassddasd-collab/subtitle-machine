// A delta belongs to exactly one acknowledged window. Never splice a new
// scene, source or revision into a window that may contain stale subtitles.
export function applyCueDelta(before, patch) {
  const window = before?.cueWindow
  if (!window || before.source !== 'script' || !before.displayEnabled ||
    !patch || patch.sessionId !== before.sessionId || window.cellId !== patch.cellId ||
    patch.base !== before.viewerRevision || !Number.isSafeInteger(patch.viewerRevision) ||
    patch.viewerRevision <= patch.base || !Array.isArray(patch.added)) return null
  const {currentIndex, startIndex, count, viewerRevision, musicActive, musicText, autoFollowDecision} = patch
  if (!Number.isInteger(currentIndex) || currentIndex < 0 || currentIndex >= window.total ||
    Math.abs(currentIndex - window.currentIndex) !== 1 ||
    startIndex !== Math.max(0, currentIndex - 2) ||
    count !== Math.min(currentIndex + 7, window.total) - startIndex) return null
  const lines = Array.from({length: count}, (_, offset) => window.lines[startIndex + offset - window.startIndex])
  for (const item of patch.added) {
    if (!Array.isArray(item)) return null
    const [offset, line] = item
    if (!Number.isInteger(offset) || offset < 0 || offset >= count || lines[offset] || !line?.id) return null
    lines[offset] = line
  }
  if (lines.some(line => !line?.id)) return null
  const line = lines[currentIndex - startIndex]
  return {...before, viewerRevision, currentIndex, musicActive, musicText, autoFollowDecision,
    line, text: line.type === 'direction' ? '' : line.text,
    cueWindow: {...window, startIndex, currentIndex, lines}}
}

export const viewerSocketOptions = {
  autoConnect: false,
  transports: ['websocket', 'polling'],
  tryAllTransports: true,
  reconnectionDelay: 1200,
  reconnectionDelayMax: 8000,
  randomizationFactor: 0.85,
}

export const viewerStartDelay = recovering => Math.floor(Math.random() * (recovering ? 1500 : 350))
