import {useEffect, useState} from 'react'
import {readPreference, savePreference} from '../lib/viewer-preferences'

export default function ScreenAwake() {
  const [wanted, setWanted] = useState(() => readPreference('viewer.awake') === 'yes')
  const [active, setActive] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!wanted || !navigator.wakeLock) return
    let disposed = false
    let lock
    const lost = () => {
      if (disposed) return
      setActive(false)
      setFailed(true)
    }
    navigator.wakeLock.request('screen').then(result => {
      if (disposed) return result.release()
      lock = result
      lock.addEventListener('release', lost)
      setActive(true)
    }).catch(lost)
    return () => {
      disposed = true
      lock?.removeEventListener('release', lost)
      lock?.release().catch(() => {})
    }
  }, [wanted])
  if (!navigator.wakeLock) return null
  return <button type="button" className="viewer-awake" aria-pressed={active} title="保持螢幕開啟"
    onClick={() => {
      const next = !wanted
      savePreference('viewer.awake', next ? 'yes' : null)
      setWanted(next)
      setFailed(false)
      setActive(false)
    }}>{failed ? '常亮失敗' : active ? '已常亮' : '常亮'}</button>
}
