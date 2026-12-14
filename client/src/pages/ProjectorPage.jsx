import PublicDisplayAccess from '../components/PublicDisplayAccess'
import {watchPublicAccess} from '../lib/public-access'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import { io } from 'socket.io-client'
import CaptionSurface from '../components/CaptionSurface'
import {latestCaptionRows} from '../lib/caption-frame'
import { useAutoFollowDisplayAck } from '../lib/useAutoFollowDisplayAck'
import {
  DEFAULT_PROJECTOR_LAYOUT,
  normalizeDisplayPayload,
  normalizeLiveTranslationPatch,
  normalizeProjectorLayout,
  normalizeProjectorRevision,
  resolveAvailableLanguageId,
  resolveLanguageDisplayList,
  resolveLineText,
  roleToColor,
} from '../lib/displayPayload'

const PUBLIC_STATE_REFRESH_INTERVAL_MS = 15000
const PUBLIC_RECOVERY_RETRY_DELAY_MS = 1200

const ProjectorPage = () => {
  const { projectorToken } = useParams()
  const location = useLocation()
  const resolvedProjectorToken = projectorToken || new URLSearchParams(location.search).get('projector') || ''
  return <PublicDisplayAccess key={resolvedProjectorToken} token={resolvedProjectorToken} display={ProjectorDisplay} projector />
}

const ProjectorDisplay = ({token: resolvedProjectorToken, onExpired, onTimeout}) => {
  const [line, setLine] = useState(null)
  const [liveEntries, setLiveEntries] = useState([])
  const [liveLines, setLiveLines] = useState([])
  const [, setMusicActive] = useState(false)
  const [, setMusicText] = useState('此處有音樂')
  const [displayEnabled, setDisplayEnabled] = useState(true)
  const [lineSource, setLineSource] = useState('script')
  const [captionPresentation, setCaptionPresentation] = useState({performance: false, animation: true, languageCodes: {}})
  const [languages, setLanguages] = useState([])
  const [projectorLanguageId, setProjectorLanguageId] = useState('primary')
  const [projectorSecondaryLanguageId, setProjectorSecondaryLanguageId] = useState(undefined)
  const [projectorLanguageMode, setProjectorLanguageMode] = useState('single')
  const [layout, setLayout] = useState(DEFAULT_PROJECTOR_LAYOUT)
  const [roleColorEnabled, setRoleColorEnabled] = useState(true)
  const [blankOnDisconnect, setBlankOnDisconnect] = useState(false)
  const [lostLink, setLostLink] = useState(true)
  const [, setConnectionIssue] = useState('')
  const [hasLoadedState, setHasLoadedState] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const containerRef = useRef(null)
  const socketRef = useRef(null)
  const observeAutoFollowDisplay = useAutoFollowDisplayAck(socketRef)
  const layoutRevisionRef = useRef(0)
  const hasLoadedStateRef = useRef(false)
  const recoveryTimerRef = useRef(null)
  const pendingStatusReportsRef = useRef([])
  const lastStatusReportKeyRef = useRef('')
  const liveTranslationPatchRef = useRef({ streamId: '', revision: 0 })
  const liveTranscriptionPatchRef = useRef({ streamId: '', revision: 0 })

  const clearRecoveryTimer = useCallback(() => {
    if (!recoveryTimerRef.current) return
    window.clearTimeout(recoveryTimerRef.current)
    recoveryTimerRef.current = null
  }, [])

  const flushQueuedStatusReports = useCallback(() => {
    const socket = socketRef.current
    if (!socket?.connected || pendingStatusReportsRef.current.length === 0) {
      return
    }

    const queuedReports = [...pendingStatusReportsRef.current]
    pendingStatusReportsRef.current = []
    queuedReports.forEach((report) => {
      socket.emit('projector:status', report)
    })
  }, [])

  const reportProjectorStatus = useCallback((rawReport) => {
    const level =
      rawReport?.level === 'error'
        ? 'error'
        : rawReport?.level === 'warning'
          ? 'warning'
          : 'info'
    const code =
      typeof rawReport?.code === 'string' ? rawReport.code.trim() : ''
    const message =
      typeof rawReport?.message === 'string' ? rawReport.message.trim() : ''

    if (!code && !message) return

    const report = {
      level,
      code: code || `projector-${level}`,
      message: message || code || '投影端狀態更新',
      occurredAt: Date.now(),
    }
    const reportKey = `${report.level}:${report.code}:${report.message}`
    if (lastStatusReportKeyRef.current === reportKey) {
      return
    }
    lastStatusReportKeyRef.current = reportKey

    const socket = socketRef.current
    if (socket?.connected) {
      socket.emit('projector:status', report)
      return
    }

    pendingStatusReportsRef.current = [
      ...pendingStatusReportsRef.current.slice(-4),
      report,
    ]
  }, [])

  const markProjectorRecovered = useCallback(() => {
    if (
      lastStatusReportKeyRef.current.startsWith('warning:') ||
      lastStatusReportKeyRef.current.startsWith('error:')
    ) {
      reportProjectorStatus({
        level: 'info',
        code: 'recovered',
        message: '投影端已恢復正常',
      })
    }
  }, [reportProjectorStatus])

  const applyProjectorLayoutPayload = useCallback((rawLayout, rawRevision) => {
    const nextRevision = normalizeProjectorRevision(rawRevision)
    if (nextRevision < layoutRevisionRef.current) return
    layoutRevisionRef.current = nextRevision
    setLayout(normalizeProjectorLayout(rawLayout))
  }, [])

  const applyProjectorDisplayPayload = useCallback(
    (payload) => {
      if (Number.isSafeInteger(payload?.revision) && payload.revision < layoutRevisionRef.current) return
      const next = normalizeDisplayPayload(payload)
      setBlankOnDisconnect(payload.blankOnDisconnect === true)
      setDisplayEnabled(next.enabled)
      setLine(next.line)
      setLiveEntries(next.liveEntries)
      setLiveLines(next.liveLines)
      setMusicActive(next.musicActive)
      setMusicText(next.musicText)
      setCaptionPresentation(next.captionPresentation)
      setLineSource(next.source)
      setLanguages(next.languages)
      setProjectorLanguageId(
        resolveAvailableLanguageId(next.languages, next.defaultLanguageId),
      )
      setProjectorLanguageMode(next.languageMode)
      setProjectorSecondaryLanguageId(next.secondaryLanguageId)
      applyProjectorLayoutPayload(next.layout, next.revision)
      setRoleColorEnabled(next.roleColorEnabled)
      hasLoadedStateRef.current = true
      setHasLoadedState(true)
      setConnectionIssue('')
      observeAutoFollowDisplay(payload)
    },
    [applyProjectorLayoutPayload, observeAutoFollowDisplay],
  )

  useEffect(() => {
    if (!resolvedProjectorToken) return
    const controller = new AbortController()
    const socket = io()
    socketRef.current = socket
    const joinProjectorSession = () => {
      socket.emit('join', {
        projectorToken: resolvedProjectorToken,
        role: 'projector',
      })
    }

    let generation = 0
    const fetchProjectorState = async () => {
      const requested = ++generation
      try {
        const response = await fetch(`/api/projector/${encodeURIComponent(resolvedProjectorToken)}`, {signal: controller.signal, cache: 'no-store'})
        const data = await response.json().catch(() => ({}))
        if (controller.signal.aborted) return
        if (response.status === 410) return onExpired(data)
        if (generation !== requested) return
        if (!response.ok) throw new Error(data?.message || '無法載入投影字幕')
        applyProjectorDisplayPayload(data)
        markProjectorRecovered()
      } catch (error) {
        if (controller.signal.aborted) return
        reportProjectorStatus({
          level: 'warning',
          code: 'fetch_failed',
          message: error.message || '與伺服器重新同步失敗',
        })
        setConnectionIssue(error.message || '與伺服器重新同步失敗')
      }
    }

    const scheduleRecoveryFetch = () => {
      clearRecoveryTimer()
      recoveryTimerRef.current = window.setTimeout(() => {
        recoveryTimerRef.current = null
        void fetchProjectorState()
      }, PUBLIC_RECOVERY_RETRY_DELAY_MS)
    }

    socket.on('connect', () => {
      joinProjectorSession()
      flushQueuedStatusReports()
      void fetchProjectorState()
    })

    socket.on('disconnect', () => {
      generation++
      setLostLink(true)
      if (hasLoadedStateRef.current) {
        reportProjectorStatus({
          level: 'warning',
          code: 'socket_disconnect',
          message: '投影端與伺服器連線中斷',
        })
        setConnectionIssue('與伺服器連線中斷，正在重新連線')
        scheduleRecoveryFetch()
      }
    })

    socket.on('projector:update', (payload) => {
      generation++
      setLostLink(false)
      applyProjectorDisplayPayload(payload)
      markProjectorRecovered()
    })

    socket.on('projector:live-update', (payload) => {
      generation++
      const streamId =
        typeof payload?.streamId === 'string' ? payload.streamId : ''
      const revision = Number.isSafeInteger(payload?.revision)
        ? payload.revision
        : 0
      if (!streamId || revision <= 0 || payload?.active !== true ||
        (payload.projectorRevision && payload.projectorRevision < layoutRevisionRef.current)) return
      const previous = liveTranscriptionPatchRef.current
      if (previous.streamId === streamId && revision <= previous.revision) {
        return
      }
      liveTranscriptionPatchRef.current = { streamId, revision }
      if (Number.isSafeInteger(payload.projectorRevision)) layoutRevisionRef.current = Math.max(layoutRevisionRef.current, payload.projectorRevision)

      const next = normalizeDisplayPayload(payload)
      setDisplayEnabled(next.enabled)
      setLine(next.line)
      setLiveEntries(next.liveEntries)
      setLiveLines(next.liveLines)
      setCaptionPresentation(next.captionPresentation)
      setLineSource('transcription')
      hasLoadedStateRef.current = true
      setHasLoadedState(true)
      setConnectionIssue('')
      markProjectorRecovered()
    })

    socket.on('projector:translation-patch', (payload) => {
      const patch = normalizeLiveTranslationPatch(payload)
      if (!patch.streamId) return
      const previous = liveTranslationPatchRef.current
      if (
        previous.streamId === patch.streamId &&
        patch.revision <= previous.revision
      ) {
        return
      }
      liveTranslationPatchRef.current = {
        streamId: patch.streamId,
        revision: patch.revision,
      }
      setLiveEntries(patch.liveEntries)
      setLiveLines(patch.liveLines)
    })

    socket.on('projector:layout', (payload) => {
      applyProjectorLayoutPayload(payload?.layout, payload?.revision)
    })

    const offline = () => {
      setLostLink(true)
      socket.disconnect()
    }
    const online = () => socket.connect()
    window.addEventListener('offline', offline)
    window.addEventListener('online', online)
    socket.on('projector:expired', onExpired)
    const stopWatching = watchPublicAccess(socket, onExpired, onTimeout)
    void fetchProjectorState()
    const intervalId = window.setInterval(fetchProjectorState, PUBLIC_STATE_REFRESH_INTERVAL_MS)
    return () => {
      window.removeEventListener('offline', offline)
      window.removeEventListener('online', online)
      stopWatching()
      controller.abort()
      window.clearInterval(intervalId)
      socket.removeAllListeners()
      clearRecoveryTimer()
      socket.disconnect()
      if (socketRef.current === socket) {
        socketRef.current = null
      }
    }
  }, [
    applyProjectorDisplayPayload,
    applyProjectorLayoutPayload,
    onExpired, onTimeout,
    clearRecoveryTimer,
    flushQueuedStatusReports,
    markProjectorRecovered,
    reportProjectorStatus,
    resolvedProjectorToken,
  ])

  useEffect(() => {
    const handler = () => {
      const active =
        document.fullscreenElement ||
        document.webkitFullscreenElement ||
        document.mozFullScreenElement ||
        document.msFullscreenElement
      setIsFullscreen(Boolean(active))
    }

    document.addEventListener('fullscreenchange', handler)
    document.addEventListener('webkitfullscreenchange', handler)
    document.addEventListener('mozfullscreenchange', handler)
    document.addEventListener('MSFullscreenChange', handler)
    return () => {
      document.removeEventListener('fullscreenchange', handler)
      document.removeEventListener('webkitfullscreenchange', handler)
      document.removeEventListener('mozfullscreenchange', handler)
      document.removeEventListener('MSFullscreenChange', handler)
    }
  }, [])

  const requestFullscreen = (element) => {
    if (!element) return Promise.reject(new Error('No element'))
    const method =
      element.requestFullscreen ||
      element.webkitRequestFullscreen ||
      element.mozRequestFullScreen ||
      element.msRequestFullscreen
    if (method) {
      const result = method.call(element)
      if (result?.catch) {
        result.catch(() => {})
      }
      return result || Promise.resolve()
    }
    return Promise.reject(new Error('Fullscreen not supported'))
  }

  const exitFullscreen = () => {
    const exitMethod =
      document.exitFullscreen ||
      document.webkitExitFullscreen ||
      document.mozCancelFullScreen ||
      document.msExitFullscreen
    if (exitMethod) {
      const result = exitMethod.call(document)
      if (result?.catch) {
        result.catch(() => {})
      }
      return result || Promise.resolve()
    }
    return Promise.reject(new Error('Exit fullscreen not supported'))
  }

  const toggleFullscreen = useCallback(() => {
    const container = containerRef.current
    if (!container) return

    const active =
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement ||
      document.msFullscreenElement

    if (!active) {
      requestFullscreen(container).catch((error) => {
        reportProjectorStatus({
          level: 'warning',
          code: 'fullscreen_enter_failed',
          message: error?.message || '無法進入全螢幕',
        })
      })
    } else {
      exitFullscreen().catch((error) => {
        reportProjectorStatus({
          level: 'warning',
          code: 'fullscreen_exit_failed',
          message: error?.message || '無法離開全螢幕',
        })
      })
    }
  }, [reportProjectorStatus])

  useEffect(() => {
    const handleKeyDown = (event) => {
      const activeElement = document.activeElement
      const editingField =
        activeElement &&
        (activeElement.isContentEditable ||
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeElement.tagName))

      if (
        editingField ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return
      }

      if (event.key.toLowerCase() !== 'f') return
      event.preventDefault()
      toggleFullscreen()
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [toggleFullscreen])

  useEffect(() => {
    const handleRuntimeError = (event) => {
      reportProjectorStatus({
        level: 'error',
        code: 'runtime_error',
        message: event?.message || '投影端發生未預期錯誤',
      })
    }

    const handleUnhandledRejection = (event) => {
      const reason = event?.reason
      reportProjectorStatus({
        level: 'error',
        code: 'unhandled_rejection',
        message:
          typeof reason === 'string'
            ? reason
            : reason?.message || '投影端發生未處理的 Promise 錯誤',
      })
    }

    window.addEventListener('error', handleRuntimeError)
    window.addEventListener('unhandledrejection', handleUnhandledRejection)
    return () => {
      window.removeEventListener('error', handleRuntimeError)
      window.removeEventListener('unhandledrejection', handleUnhandledRejection)
    }
  }, [reportProjectorStatus])

  const resolvedLayout = normalizeProjectorLayout(layout)
  const projectorStyle = {
    background: lostLink && blankOnDisconnect ? '#000' : undefined,
    '--projector-font-scale': Math.max(resolvedLayout.fontSizePercent, 0) / 100,
    '--projector-block-width': `${resolvedLayout.widthPercent}vw`,
    '--projector-offset-x': `${resolvedLayout.offsetX}vw`,
    '--projector-offset-y': `${resolvedLayout.offsetY}vh`,
  }
  const shouldRenderLiveFeed = displayEnabled && lineSource === 'transcription'
  const shouldRenderScriptText =
    displayEnabled &&
    lineSource !== 'transcription' &&
    line &&
    line.type !== 'direction'
  const scriptText = shouldRenderScriptText
    ? resolveLanguageDisplayList(
        languages,
        resolveAvailableLanguageId(languages, projectorLanguageId),
        projectorLanguageMode,
        projectorSecondaryLanguageId,
      )
        .map((language) => ({
          id: language.id,
          text: resolveLineText(line, language.id),
        }))
        .filter((entry) => entry.text.trim())
    : []
  const scriptTextColor =
    roleColorEnabled && shouldRenderScriptText ? roleToColor(line?.role, line?.roleColor) : ''
  const entries =
    liveEntries.length > 0
      ? liveEntries
      : liveLines.map((text) => ({
          text,
          speakerId: null,
          isFinal: true,
        }))

  return (
    <div className="projector-page" ref={containerRef} style={projectorStyle}>
      <button
        type="button"
        className="projector-fullscreen-hotspot"
        onClick={toggleFullscreen}
        aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
      />

      <div className="projector-stage" style={lostLink && blankOnDisconnect ? {visibility: 'hidden'} : undefined}>
        <div className="projector-subtitle-block">
          {shouldRenderLiveFeed && !captionPresentation.performance ? (
            <div className="projector-live-feed">
              {entries.map((entry, index) => {
                const isLatest = index === entries.length - 1
                return (
                  <div
                    key={`${index}-${entry.text}`}
                    className={`projector-live-line${
                      isLatest ? ' projector-live-line-active' : ''
                    }${entry.isFinal && isLatest ? ' projector-live-line-final' : ''}`}
                  >
                    {entry.text}
                  </div>
                )
              })}
            </div>
          ) : (
            <CaptionSurface scope={`${resolvedProjectorToken}:${projectorLanguageId}:${projectorSecondaryLanguageId || ''}:${projectorLanguageMode}`}
              enabled={hasLoadedState && displayEnabled} source={line?.type === 'direction' && lineSource !== 'transcription' ? 'direction' : lineSource}
              scriptRows={scriptText} entryId={lineSource === 'transcription' ? entries.at(-1)?.id || '' : line?.id || ''}
              liveRows={latestCaptionRows(entries, resolveLanguageDisplayList(languages, projectorLanguageId, projectorLanguageMode, projectorSecondaryLanguageId)
                .map(l => ({id: l.id, source: captionPresentation.languageCodes[l.id] === 'source', code: captionPresentation.languageCodes[l.id]})))}
              color={scriptTextColor} animation={captionPresentation.performance && captionPresentation.animation}
              className="projector-text" strong/>

          )}
        </div>
      </div>
    </div>
  )
}

export default ProjectorPage
