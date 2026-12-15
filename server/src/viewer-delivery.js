// Cache identifiers, never permissions or mutable cell objects. Revalidate each
// hit so a deleted scene or rotated link cannot follow the active performance.
function createViewerIndex(sessions, legacyCell) {
  const lookup = new Map();
  function find(token) {
    const hit = lookup.get(token);
    if (hit) {
      const session = sessions.get(hit.id);
      if (session) {
        const cell = hit.legacy
          ? session.viewerToken === token && legacyCell(session)
          : session.cells.find(item => item.id === hit.cellId && item.viewerToken === token);
        if (cell) return {session, cell};
      }
      lookup.delete(token);
    }
    for (const session of sessions.values()) {
      const legacy = session.viewerToken === token;
      const cell = legacy ? legacyCell(session) : session.cells.find(item => item.viewerToken === token);
      if (!cell) continue;
      lookup.set(token, {id: session.id, cellId: cell.id, legacy});
      return {session, cell};
    }
    return null;
  }
  return {find, clear: () => lookup.clear()};
}

// Script viewers only need display fields. Never repeat private recognition
// settings in the incremental protocol.
function compactView(payload) {
  if (!payload.transcription) return payload;
  const {language, isFinal, translationLanguages, sourceLanguages, allowedTranslationLanguageCodes, translationStatus} = payload.transcription;
  return {...payload, transcription: {language, isFinal, translationLanguages, sourceLanguages, allowedTranslationLanguageCodes, translationStatus}};
}

function cueDelta(before, next) {
  const a = before?.cueWindow, b = next.cueWindow;
  if (!a || !b || !before.displayEnabled || !next.displayEnabled ||
      before.source !== 'script' || next.source !== 'script' ||
      before.sessionId !== next.sessionId || a.cellId !== b.cellId ||
      before.viewerRevision >= next.viewerRevision || a.total !== b.total ||
      Math.abs(a.currentIndex - b.currentIndex) !== 1) return null;
  // Only reuse immutable overlapping cues. Edits, role changes, translations
  // and mode changes always fall back to a fresh bounded snapshot.
  for (const key of ['languages','defaultLanguageId','roleColorEnabled','captionPresentation','transcription','viewerToken']) {
    if (JSON.stringify(before[key]) !== JSON.stringify(next[key])) return null;
  }
  const added = [];
  for (const [offset, line] of b.lines.entries()) {
    const prior = a.lines[b.startIndex + offset - a.startIndex];
    if (!prior) added.push([offset, line]);
    else if (JSON.stringify(prior) !== JSON.stringify(line)) return null;
  }
  const {sessionId, viewerRevision, currentIndex, musicActive, musicText, autoFollowDecision} = next;
  return {sessionId, viewerRevision, base: before.viewerRevision, cellId: b.cellId,
    currentIndex, startIndex: b.startIndex, count: b.lines.length, added, musicActive, musicText, autoFollowDecision};
}

function createViewerDelivery() {
  const snapshots = new WeakMap(), previous = new WeakMap();
  function read(session, cellId, mode, revision, build) {
    let cache = snapshots.get(session);
    if (!cache || cache.revision !== revision) {
      cache = {revision, entries: new Map()};
      snapshots.set(session, cache);
    }
    const key = mode + ':' + cellId;
    if (!cache.entries.has(key)) cache.entries.set(key, build());
    return cache.entries.get(key);
  }
  function remember(session, payload) {
    if (payload.cueWindow && payload.source === 'script') previous.set(session, payload);
    else previous.delete(session);
  }
  function publish(session, payload, emit) {
    const patch = cueDelta(previous.get(session), payload);
    remember(session, payload);
    emit(patch ? 'prompter:delta' : 'prompter:update', patch || payload);
  }
  return {read, remember, publish, invalidate(session) {snapshots.delete(session); previous.delete(session);}};
}

module.exports = {createViewerIndex, createViewerDelivery, compactView, cueDelta};
