import {useLayoutEffect, useRef, useState} from 'react'

// Editing keeps every textarea mounted. In performance mode only the nearby
// rows need DOM nodes. Spacers estimate off-screen height; preserve the first
// visible row when a batch of variable-height captions is replaced.
const ESTIMATE = 56
const BATCH = 80
const BUFFER = 20

export function useCueWindow(lines, editing, request, listRef, rowRefs) {
  const [range, setRange] = useState({start: 0, request: null})
  const anchor = useRef(null)
  const enabled = !editing && lines.length > BATCH
  const requested = enabled && request !== range.request && request
    ? lines.findIndex(line => line.id === request.lineId) : -1
  const limit = Math.max(0, lines.length - BATCH)
  const clamp = value => Math.max(0, Math.min(limit, value))
  const start = enabled ? clamp(requested >= 0 ? requested - BUFFER : range.start) : 0
  const end = enabled ? start + BATCH : lines.length

  useLayoutEffect(() => {
    if (request !== range.request) {
      anchor.current = null
      setRange({start, request})
    } else if (anchor.current) {
      const {index, top} = anchor.current
      const row = rowRefs.current[index]
      if (row && listRef.current) listRef.current.scrollTop += row.getBoundingClientRect().top - top
      anchor.current = null
    }
  }, [request, range, start, rowRefs, listRef])

  const onScroll = event => {
    if (!enabled) return
    const list = event.currentTarget
    const top = list.getBoundingClientRect().top
    const bottom = top + list.clientHeight
    const first = rowRefs.current[start]?.getBoundingClientRect()
    const last = rowRefs.current[end - 1]?.getBoundingClientRect()
    if (!first || !last) return
    if ((!start || first.top < top - 450) && (end === lines.length || last.bottom > bottom + 450)) return
    let next
    if (first.top > bottom || last.bottom < top) {
      // Scrollbar thumb jumped beyond the mounted rows.
      next = first.top > bottom ? Math.floor(list.scrollTop / ESTIMATE)
        : end + Math.floor((top - last.bottom) / ESTIMATE)
    } else {
      next = start
      while (next < end - 1 && rowRefs.current[next]?.getBoundingClientRect().bottom < top) next++
      const row = rowRefs.current[next]
      if (row && clamp(next - BUFFER) !== start) anchor.current = {index: next, top: row.getBoundingClientRect().top}
    }
    const target = clamp(next - BUFFER)
    if (target !== start) setRange({start: target, request})
  }
  return {start, rows: enabled ? lines.slice(start, end) : lines, onScroll,
    before: start * ESTIMATE, after: (lines.length - end) * ESTIMATE}
}
