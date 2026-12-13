import {createElement, useCallback, useEffect, useState} from 'react'
import {flushSync} from 'react-dom'

// All text, browsing state and pending requests live below this boundary.
// Removing the display also prevents late messages from reviving a closed view.
export default function PublicDisplayAccess({display: Display, token, projector = false}) {
  const [failure, setFailure] = useState(null)
  const [generation, setGeneration] = useState(0)
  const [suspended, setSuspended] = useState(false)
  const expire = useCallback(payload => setFailure(payload), [])
  const retry = useCallback(() => setGeneration(value => value + 1), [])

  useEffect(() => {
    const suspend = () => flushSync(() => setSuspended(true))
    const resume = () => setSuspended(false)
    const visibility = () => document.hidden ? suspend() : resume()
    // Clear synchronously before the browser can freeze a page for back/forward navigation.
    window.addEventListener('pagehide', suspend)
    window.addEventListener('pageshow', resume)
    if (!projector) {
      document.addEventListener('visibilitychange', visibility)
      if (document.hidden) setSuspended(true)
    }
    return () => {
      window.removeEventListener('pagehide', suspend)
      window.removeEventListener('pageshow', resume)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [projector])

  if (failure || suspended) {
    if (projector) return <div className="projector-page" style={{background: '#000'}} />
    return <main className="viewer-page" role="status">
      {failure && (failure.reason === 'ended'
        ? <><h2>本場演出已結束</h2><p>感謝您的觀賞</p></>
        : <><h2>觀看連結已失效</h2><p>{failure.message}</p></>)}
    </main>
  }
  return createElement(Display, {key: generation, token, onExpired: expire, onTimeout: retry})
}
