import PublicDisplayAccess from '../components/PublicDisplayAccess'
import {watchPublicAccess} from '../lib/public-access'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import FollowPrompter from '../components/FollowPrompter'
import CaptionSurface from '../components/CaptionSurface'
import {latestCaptionRows} from '../lib/caption-frame'
import ScreenAwake from '../components/ScreenAwake'
import {readPreference, savePreference, preferredMode} from '../lib/viewer-preferences'
import { PublicDisplayGate } from '../lib/public-display'
import { io } from 'socket.io-client'
import {applyCueDelta, viewerSocketOptions, viewerStartDelay} from '../lib/cue-delta'
import { useAutoFollowDisplayAck } from '../lib/useAutoFollowDisplayAck'
import {
  normalizeDisplayPayload,
  normalizeLiveTranslationPatch,
  resolveAvailableLanguageId,
  resolveLineText,
  roleToColor,
} from '../lib/displayPayload'

const VIEWER_FONT_STORAGE_KEY = 'subtitleMachineViewerFontPercent'
const PROMPTER_FONT_STORAGE_KEY = 'subtitleMachinePrompterFontPercent'
const VIEWER_LIVE_LANGUAGE_STORAGE_KEY = 'subtitleMachineViewerLiveLanguage'
const DEFAULT_VIEWER_FONT_PERCENT = 100
const MIN_VIEWER_FONT_PERCENT = 70
const MAX_VIEWER_FONT_PERCENT = 180
const VIEWER_FONT_STEP = 10
const PUBLIC_RECOVERY_RETRY_DELAY_MS = 1200
const PUBLIC_RECOVERY_JITTER_MS = 600

const getInitialViewerFontPercent = (key = VIEWER_FONT_STORAGE_KEY) => {
  if (typeof window === 'undefined') return DEFAULT_VIEWER_FONT_PERCENT
  const value = readPreference(key)
  const stored = value === null ? DEFAULT_VIEWER_FONT_PERCENT : Number(value)
  if (!Number.isFinite(stored)) return DEFAULT_VIEWER_FONT_PERCENT
  return Math.min(
    Math.max(Math.round(stored), MIN_VIEWER_FONT_PERCENT),
    MAX_VIEWER_FONT_PERCENT,
  )
}

const ViewerPage = () => {
  const { viewerToken } = useParams()
  const location = useLocation()
  const resolvedViewerToken = viewerToken || new URLSearchParams(location.search).get('viewer') || ''
  return <PublicDisplayAccess key={resolvedViewerToken} token={resolvedViewerToken} display={ViewerDisplay} />
}

const ViewerDisplay = ({token: resolvedViewerToken, onExpired, onTimeout}) => {
  const location = useLocation()
  const navigate = useNavigate()
  const [mode, setMode] = useState(() => preferredMode(location.search))
  useEffect(() => { setMode(preferredMode(location.search)) }, [location.search])
  const [toolbarHidden, setToolbarHidden] = useState(false)
  const hideTimer = useRef(null)
  const reveal = useCallback(() => {
    clearTimeout(hideTimer.current)
    setToolbarHidden(false)
    hideTimer.current = setTimeout(() => setToolbarHidden(true), 5500)
  }, [])
  useEffect(() => {
    reveal()
    return () => clearTimeout(hideTimer.current)
  }, [reveal, mode])
  const languageKey = useRef('')
  const isPrompter = mode === 'prompter'
  const [line, setLine] = useState(null)
  const [liveEntries, setLiveEntries] = useState([])
  const [liveLines, setLiveLines] = useState([])
  const [musicActive, setMusicActive] = useState(false)
  const [musicText, setMusicText] = useState('此處有音樂')
  const [displayEnabled, setDisplayEnabled] = useState(true)
  const [lineSource, setLineSource] = useState('script')
  const [captionPresentation, setCaptionPresentation] = useState({performance: false, animation: true, languageCodes: {}})
  const [waitingMessage, setWaitingMessage] = useState('')
  const [transcriptionIsFinal, setTranscriptionIsFinal] = useState(true)
  const [liveTranslationLanguages, setLiveTranslationLanguages] = useState([])
  const [transcriptionLanguage, setTranscriptionLanguage] = useState('zh-TW')
  const [transcriptionSourceLanguages, setTranscriptionSourceLanguages] =
    useState([])
  const [selectedLiveLanguage, setSelectedLiveLanguage] = useState(() => {
    if (typeof window === 'undefined') return 'source'
    return readPreference(VIEWER_LIVE_LANGUAGE_STORAGE_KEY) || 'source'
  })
  const [languages, setLanguages] = useState([])
  const [viewerDefaultLanguageId, setViewerDefaultLanguageId] = useState('primary')
  const [selectedLanguageId, setSelectedLanguageId] = useState('primary')
  const [hasLanguageOverride, setHasLanguageOverride] = useState(false)
  const [roleColorEnabled, setRoleColorEnabled] = useState(true)
  const [viewerFontPercent, setViewerFontPercent] = useState(
    () => getInitialViewerFontPercent(),
  )
  const [prompterFontPercent, setPrompterFontPercent] = useState(() => getInitialViewerFontPercent(PROMPTER_FONT_STORAGE_KEY))
  const [cueWindow, setCueWindow] = useState(null)
  const [currentIndex, setCurrentIndex] = useState(0)
  const pageRef = useRef(null)
  const [expanded, setExpanded] = useState(false)
  const fullscreenPending = useRef(false)
  const gateRef = useRef(null)
  if (!gateRef.current) gateRef.current = new PublicDisplayGate(mode)
  const rejoinRef = useRef(null)
  const [fatalError, setFatalError] = useState('')
  const [connectionIssue, setConnectionIssue] = useState('')
  const [hasLoadedState, setHasLoadedState] = useState(false)
  const liveFeedRef = useRef(null)
  const socketRef = useRef(null)
  const observeAutoFollowDisplay = useAutoFollowDisplayAck(socketRef, `${resolvedViewerToken}:${mode}`)
  const prompterDisplayPayload = useRef(null)
  const reportPrompterPosition = useCallback(index => {
    const payload = prompterDisplayPayload.current
    observeAutoFollowDisplay(payload?.currentIndex === index ? payload : null)
  }, [observeAutoFollowDisplay])
  const hasLoadedStateRef = useRef(false)
  const recoveryTimerRef = useRef(null)
  const effectiveLiveLanguage = captionPresentation.performance
    ? captionPresentation.languageCodes[selectedLanguageId] || selectedLiveLanguage : selectedLiveLanguage
  const selectedLiveLanguageRef = useRef(effectiveLiveLanguage)
  const lineSourceRef = useRef(lineSource)
  const liveTranslationPatchRef = useRef({ streamId: '', revision: 0 })
  const liveTranscriptionPatchRef = useRef({ streamId: '', revision: 0 })

  useEffect(() => {
    const viewport = document.querySelector('meta[name="viewport"]')
    const originalViewport = viewport.content
    viewport.content = `${originalViewport}, viewport-fit=cover`
    document.documentElement.classList.add('viewer-document')
    const syncFullscreen = () => {
      setExpanded(Boolean(document.fullscreenElement && document.fullscreenElement === pageRef.current))
    }
    document.addEventListener('fullscreenchange', syncFullscreen)
    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreen)
      document.documentElement.classList.remove('viewer-document')
      viewport.content = originalViewport
    }
  }, [])

  const toggleFullscreen = async () => {
    const page = pageRef.current
    if (!page || fullscreenPending.current) return
    fullscreenPending.current = true
    try {
      if (document.fullscreenElement === page) {
        await document.exitFullscreen()
      } else if (expanded) {
        setExpanded(false)
      } else if (document.fullscreenEnabled && page.requestFullscreen) {
        await page.requestFullscreen()
      } else {
        setExpanded(true)
      }
    } catch {
      // Keep the in-page toggle usable when the browser declines fullscreen.
      if (page === pageRef.current) setExpanded(true)
    } finally {
      fullscreenPending.current = false
    }
  }

  useEffect(() => {
    if (typeof window === 'undefined') return
    savePreference(
      VIEWER_FONT_STORAGE_KEY,
      String(viewerFontPercent),
    )
  }, [viewerFontPercent])

  useEffect(() => {
    savePreference(PROMPTER_FONT_STORAGE_KEY, String(prompterFontPercent))
  }, [prompterFontPercent])

  useEffect(() => {
    const gate = gateRef.current
    if (gate.mode === mode) return
    gate.select(mode)
    setCueWindow(null)
    prompterDisplayPayload.current = null
    observeAutoFollowDisplay(null)
    rejoinRef.current?.()
  }, [mode, observeAutoFollowDisplay])

  useEffect(() => {
    if (!isPrompter || fatalError) return
    const htmlOverflow = document.documentElement.style.overflow
    const bodyOverflow = document.body.style.overflow
    document.documentElement.style.overflow = 'hidden'
    document.body.style.overflow = 'hidden'
    return () => {
      document.documentElement.style.overflow = htmlOverflow
      document.body.style.overflow = bodyOverflow
    }
  }, [isPrompter, fatalError, hasLoadedState, connectionIssue])

  const clearRecoveryTimer = useCallback(() => {
    if (!recoveryTimerRef.current) return
    window.clearTimeout(recoveryTimerRef.current)
    recoveryTimerRef.current = null
  }, [])

  const applyViewerPayload = useCallback((payload, requestedMode, generation) => {
    if (!gateRef.current.accepts(payload, requestedMode, generation)) return
    const next = normalizeDisplayPayload(payload)
    setCueWindow(next.cueWindow)
    setCurrentIndex(next.currentIndex)
    setWaitingMessage(
      payload?.source === 'waiting'
        ? payload?.waitingMessage || '本場次尚未開始'
        : '',
    )
    setDisplayEnabled(next.enabled)
    setLine(next.line)
    setLiveEntries(next.liveEntries)
    setLiveLines(next.liveLines)
    setMusicActive(next.musicActive)
    setMusicText(next.musicText)
    lineSourceRef.current = next.source
    setCaptionPresentation(next.captionPresentation)
    setLineSource(next.source)
    if (payload.sessionId && languageKey.current !== 'viewer.language.' + payload.sessionId) {
      languageKey.current = 'viewer.language.' + payload.sessionId
      const preferred = readPreference(languageKey.current)
      if (preferred && next.languages.some(lang => lang.id === preferred)) {
        setSelectedLanguageId(preferred)
        setHasLanguageOverride(true)
      }
    }
    setLanguages(next.languages)
    setViewerDefaultLanguageId(
      resolveAvailableLanguageId(next.languages, next.defaultLanguageId),
    )
    setTranscriptionIsFinal(next.transcriptionIsFinal)
    setLiveTranslationLanguages(next.liveTranslationLanguages)
    setTranscriptionLanguage(next.transcriptionLanguage)
    setTranscriptionSourceLanguages(next.transcriptionSourceLanguages)
    setRoleColorEnabled(next.roleColorEnabled)
    hasLoadedStateRef.current = true
    setHasLoadedState(true)
    setConnectionIssue(socketRef.current?.connected ? '' : '即時連線中斷，正在重連')
    setFatalError('')
    prompterDisplayPayload.current = requestedMode === 'prompter' ? payload : null
    if (requestedMode !== 'prompter' || next.source !== 'script' || !next.enabled) observeAutoFollowDisplay(payload)
  }, [observeAutoFollowDisplay])

  const classifyPublicFailure = useCallback((response, data, fallbackMessage) => {
    const reason =
      typeof data?.reason === 'string' && data.reason.trim().length > 0
        ? data.reason.trim()
        : ''
    const message =
      data?.error || data?.message || fallbackMessage || '無法載入字幕'
    const isTerminalReason = reason === 'ended' || reason === 'deleted'
    const fatal =
      isTerminalReason ||
      response?.status === 410

    return { fatal, message, reason }
  }, [])

  useEffect(() => {
    if (!resolvedViewerToken) {
      setFatalError('缺少檢視端連結')
      return
    }

    gateRef.current.reset()
    hasLoadedStateRef.current = false
    setHasLoadedState(false)
    setCueWindow(null)
    liveTranscriptionPatchRef.current = { streamId: '', revision: 0 }
    liveTranslationPatchRef.current = { streamId: '', revision: 0 }
    const controller = new AbortController()
    let active = true
    const socket = io(viewerSocketOptions)
    let connectTimer
    const scheduleConnect = recovering => {
      clearTimeout(connectTimer)
      connectTimer = setTimeout(() => { if (active && !socket.connected) socket.connect() }, viewerStartDelay(recovering))
    }
    socketRef.current = socket
    const joinViewerSession = () => {
      if (!socket.connected) return
      const role = gateRef.current.mode === 'prompter' ? 'prompter' : 'viewer'
      socket.emit('join', { viewerToken: resolvedViewerToken, role, followOnly: role === 'prompter', cueDeltas: true })
      socket.emit('viewer:live-language', {
        languageCode:
          lineSourceRef.current === 'transcription'
            ? selectedLiveLanguageRef.current
            : 'source',
      })
    }

    rejoinRef.current = joinViewerSession

    const fetchViewerState = async () => {
      const { mode: requestedMode, generation } = gateRef.current
      const stillCurrent = () => active && requestedMode === gateRef.current.mode && generation === gateRef.current.generation
      try {
        const response = await fetch(
          `/api/viewer/${encodeURIComponent(resolvedViewerToken)}${requestedMode === 'prompter' ? '?followOnly=1' : ''}`,
          {signal: controller.signal, cache: 'no-store'},
        )
        const data = await response.json().catch(() => ({}))
        if (!stillCurrent()) return
        if (!response.ok) {
          const failure = classifyPublicFailure(response, data, '無法載入字幕')
          if (failure.fatal) {
            onExpired(failure)
          } else {
            setConnectionIssue(failure.message)
          }
          return
        }
        applyViewerPayload(data, requestedMode, generation)
      } catch (error) {
        if (!stillCurrent()) return
        setConnectionIssue(error.message || '與伺服器重新同步失敗')
      }
    }

    const scheduleRecoveryFetch = () => {
      clearRecoveryTimer()
      recoveryTimerRef.current = window.setTimeout(
        () => {
          recoveryTimerRef.current = null
          void fetchViewerState()
        },
        PUBLIC_RECOVERY_RETRY_DELAY_MS +
          Math.floor(Math.random() * PUBLIC_RECOVERY_JITTER_MS),
      )
    }

    socket.on('connect', () => {
      gateRef.current.reset()
      prompterDisplayPayload.current = null
      clearRecoveryTimer()
      joinViewerSession()
      setConnectionIssue('')
    })

    socket.on('disconnect', () => {
      if (hasLoadedStateRef.current) {
        setConnectionIssue('與伺服器連線中斷，正在重新連線')
      }
      scheduleRecoveryFetch()
    })

    socket.on('connect_error', () => {
      setConnectionIssue('連線中斷，正在重試')
      scheduleRecoveryFetch()
    })

    socket.on('viewer:update', payload => applyViewerPayload(payload, 'viewer'))
    socket.on('prompter:update', payload => applyViewerPayload(payload, 'prompter'))
    socket.on('prompter:delta', patch => {
      const gate = gateRef.current
      if (gate.mode !== 'prompter' || patch?.viewerRevision <= gate.revision) return
      const payload = applyCueDelta(prompterDisplayPayload.current, patch)
      if (payload) applyViewerPayload(payload, 'prompter')
      else {
        // A missed update can only be repaired by a new, authorized snapshot.
        gate.reset()
        prompterDisplayPayload.current = null
        joinViewerSession()
      }
    })

    const applyLiveUpdate = (payload, requestedMode) => {
      if (requestedMode !== gateRef.current.mode) return
      const streamId =
        typeof payload?.streamId === 'string' ? payload.streamId : ''
      const revision = Number.isSafeInteger(payload?.revision)
        ? payload.revision
        : 0
      if (!streamId || revision <= 0 || payload?.active !== true ||
        !gateRef.current.notePatch(payload)) return
      const previous = liveTranscriptionPatchRef.current
      if (previous.streamId === streamId && revision <= previous.revision) {
        return
      }
      liveTranscriptionPatchRef.current = { streamId, revision }

      const next = normalizeDisplayPayload(payload)
      setDisplayEnabled(next.enabled)
      setCueWindow(null)
      setMusicActive(false)
      setLine(next.line)
      setLiveEntries(next.liveEntries)
      setLiveLines(next.liveLines)
      setTranscriptionIsFinal(next.transcriptionIsFinal)
      setLiveTranslationLanguages(next.liveTranslationLanguages)
      setTranscriptionLanguage(next.transcriptionLanguage)
      setTranscriptionSourceLanguages(next.transcriptionSourceLanguages)
      lineSourceRef.current = 'transcription'
      setCaptionPresentation(next.captionPresentation)
      setLineSource('transcription')
      setWaitingMessage('')
      hasLoadedStateRef.current = true
      setHasLoadedState(true)
      setConnectionIssue('')
    }
    socket.on('viewer:live-update', payload => applyLiveUpdate(payload, 'viewer'))
    socket.on('prompter:live-update', payload => applyLiveUpdate(payload, 'prompter'))

    socket.on('viewer:translation-patch', (payload) => {
      const patch = normalizeLiveTranslationPatch(payload)
      if (
        !patch.streamId ||
        patch.languageCode !== selectedLiveLanguageRef.current ||
        lineSourceRef.current !== 'transcription'
      ) {
        return
      }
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
      setTranscriptionIsFinal(patch.transcriptionIsFinal)
    })

    socket.on('viewer:expired', onExpired)
    const stopWatching = watchPublicAccess(socket, onExpired, onTimeout)

    const recoverConnection = () => {
      if (document.visibilityState === 'hidden') return
      if (socket.connected) {
        joinViewerSession()
        return
      }
      scheduleConnect(true)
      scheduleRecoveryFetch()
    }
    const offline = () => {
      clearTimeout(connectTimer)
      setConnectionIssue('網路中斷，正在重新連線')
      socket.disconnect()
    }
    window.addEventListener('offline', offline)
    window.addEventListener('online', recoverConnection)
    scheduleConnect(false)

    return () => {
      active = false
      clearTimeout(connectTimer)
      stopWatching()
      controller.abort()
      socket.removeAllListeners()
      rejoinRef.current = null
      clearRecoveryTimer()
      window.removeEventListener('offline', offline)
      window.removeEventListener('online', recoverConnection)
      socketRef.current = null
      socket.disconnect()
    }
  }, [
    applyViewerPayload,
    classifyPublicFailure,
    clearRecoveryTimer,
    resolvedViewerToken, onExpired, onTimeout,
  ])

  useEffect(() => {
    selectedLiveLanguageRef.current = effectiveLiveLanguage
    if (typeof window !== 'undefined') {
      savePreference(
        VIEWER_LIVE_LANGUAGE_STORAGE_KEY,
        selectedLiveLanguage,
      )
    }
    if (socketRef.current?.connected) socketRef.current.emit('viewer:live-language', {
      languageCode:
        lineSource === 'transcription' ? effectiveLiveLanguage : 'source',
    })
  }, [lineSource, selectedLiveLanguage, effectiveLiveLanguage])

  useEffect(() => {
    lineSourceRef.current = lineSource
  }, [lineSource])

  useEffect(() => {
    if (!languages.length) return

    const fallbackLanguageId = resolveAvailableLanguageId(
      languages,
      viewerDefaultLanguageId,
    )
    const selectedLanguageStillAvailable =
      languages.some((language) => language.id === selectedLanguageId)

    if (!hasLanguageOverride) {
      if (selectedLanguageId !== fallbackLanguageId) {
        setSelectedLanguageId(fallbackLanguageId)
      }
      return
    }

    if (selectedLanguageStillAvailable) {
      return
    }

    setSelectedLanguageId(fallbackLanguageId)
    setHasLanguageOverride(false)
  }, [
    hasLanguageOverride,
    languages,
    selectedLanguageId,
    viewerDefaultLanguageId,
  ])

  useEffect(() => {
    if (!hasLoadedState || lineSource !== 'transcription' || !liveTranslationLanguages.length || selectedLiveLanguage === 'source') return
    if (
      !liveTranslationLanguages.some(
        (language) => language?.code === selectedLiveLanguage,
      ) || selectedLiveLanguage.toLowerCase() === transcriptionLanguage.toLowerCase()
    ) {
      setSelectedLiveLanguage('source')
    }
  }, [liveTranslationLanguages, selectedLiveLanguage, transcriptionLanguage, lineSource, hasLoadedState])

  useEffect(() => {
    if (lineSource !== 'transcription' || captionPresentation.performance) return
    const container = liveFeedRef.current
    if (!container) return

    const frameId = window.requestAnimationFrame(() => {
      container.scrollTo({
        top: container.scrollHeight,
        behavior: 'smooth',
      })
    })

    return () => window.cancelAnimationFrame(frameId)
  }, [lineSource, liveEntries, liveLines, captionPresentation.performance])

  const fontPercent = isPrompter ? prompterFontPercent : viewerFontPercent
  const adjustViewerFontSize = (delta) => {
    const setFont = isPrompter ? setPrompterFontPercent : setViewerFontPercent
    setFont((prev) =>
      Math.min(
        Math.max(prev + delta, MIN_VIEWER_FONT_PERCENT),
        MAX_VIEWER_FONT_PERCENT,
      ),
    )
  }

  if (fatalError) {
    return (
      <div className="viewer-page">
        <div className="no-session">
          <h2>無法載入字幕</h2>
          <p>{fatalError}</p>
        </div>
      </div>
    )
  }

  if (!hasLoadedState) {
    return (
      <div className="viewer-page">
        <div className="no-session">
          <h2>{connectionIssue ? '正在重新連線' : '正在同步字幕…'}</h2>
          <p>{connectionIssue}</p>
        </div>
      </div>
    )
  }

  const isStageDirection = displayEnabled && line && line.type === 'direction'
  const displayText = displayEnabled
    ? isStageDirection
      ? '\u00a0'
      : resolveLineText(line, resolveAvailableLanguageId(
          languages,
          languages.some(language => language.id === selectedLanguageId)
            ? selectedLanguageId : viewerDefaultLanguageId,
        ))
    : '\u00a0'
  const scriptDisplayText = lineSource === 'script' && displayEnabled && !isStageDirection && line?.role && displayText
    ? `${line.role}：${displayText}`
    : displayText

  const textClass = `viewer-text${
    displayEnabled ? '' : ' viewer-muted'
  }${isStageDirection ? ' viewer-direction' : ''}${
    lineSource === 'transcription' ? ' viewer-live' : ''
  }`

  const roleColor =
    roleColorEnabled && !isStageDirection ? roleToColor(line?.role, line?.roleColor) : ''
  const liveFeedClassName = `viewer-live-feed${
    musicActive ? ' with-music-banner' : ''
  }`
  const viewerFontScale = viewerFontPercent / 100
  const selectedLanguageName =
    languages.find((language) => language.id === selectedLanguageId)?.name || '語言'
  const selectedLiveLanguageDefinition = liveTranslationLanguages.find(
    (language) => language?.code === selectedLiveLanguage,
  )
  const sourceLanguageDefinition = transcriptionSourceLanguages.find(
    (language) =>
      language?.code?.toLowerCase() === transcriptionLanguage.toLowerCase(),
  )
  const sourceLanguageLabel =
    sourceLanguageDefinition?.originalLabel ||
    `Original (${sourceLanguageDefinition?.name || transcriptionLanguage})`
  const availableLiveTranslationLanguages = liveTranslationLanguages.filter(
    (language) =>
      language?.code?.toLowerCase() !== transcriptionLanguage.toLowerCase(),
  )
  const selectedLiveLanguageName =
    selectedLiveLanguage === 'source'
      ? sourceLanguageLabel
      : selectedLiveLanguageDefinition?.name || selectedLiveLanguage.toUpperCase()
  const selectedLiveLanguageUi = selectedLiveLanguageDefinition?.ui || {
    live: `Live translation: ${selectedLiveLanguageName}`,
  }
  const visibleLiveEntries = (liveEntries.length > 0
    ? liveEntries
    : liveLines.map((text) => ({
        id: '',
        text,
        translations: {},
        speakerId: null,
        isFinal: transcriptionIsFinal,
      })))
    .map((entry) => ({
      ...entry,
      displayText:
        effectiveLiveLanguage === 'source'
          ? entry.text
          : entry.translations?.[effectiveLiveLanguage] || '',
    }))
    .filter((entry) => entry.displayText)

  return (
    <div
      ref={pageRef}
      className={`viewer-page public-display${isPrompter ? ' viewer-page--prompter' : ''}`}
      data-expanded={expanded}
      data-idle={toolbarHidden}
      onPointerDownCapture={reveal}
      onKeyDownCapture={reveal}
      onFocusCapture={reveal}
      style={{ '--viewer-font-scale': viewerFontScale }}
    >
      <meta name="theme-color" content="#000000" />
      <header className="public-display-header">
        <div className="viewer-toolbar">
          <div className="viewer-mode-switch" role="group" aria-label="顯示模式">
            {['viewer', 'prompter'].map(nextMode => <button key={nextMode} type="button"
              className="viewer-toolbar-button" aria-pressed={mode === nextMode}
              onClick={() => {
                const params = new URLSearchParams(location.search)
                setMode(nextMode)
                savePreference('viewer.mode', nextMode)
                params.set('mode', nextMode)
                navigate({ pathname: location.pathname, search: params.toString() }, { replace: true })
              }}>{nextMode === 'viewer' ? '單行' : '多行'}</button>)}
          </div>
          <div className="viewer-toolbar-group viewer-font-controls">
            <button
              type="button"
              className="viewer-toolbar-button"
              onClick={() => adjustViewerFontSize(-VIEWER_FONT_STEP)}
              disabled={fontPercent <= MIN_VIEWER_FONT_PERCENT}
              aria-label="縮小字體"
            >
              −
            </button>
            <button
              type="button"
              className="viewer-toolbar-button"
              onClick={() => adjustViewerFontSize(VIEWER_FONT_STEP)}
              disabled={fontPercent >= MAX_VIEWER_FONT_PERCENT}
              aria-label="放大字體"
            >
              +
            </button>
          </div>

          {(lineSource === 'transcription' && !captionPresentation.performance || languages.length > 1) && (
            <label
              className="viewer-language-menu"
              title={
                lineSource === 'transcription' && !captionPresentation.performance
                  ? selectedLiveLanguageName
                  : selectedLanguageName
              }
              aria-label="切換語言"
            >
              <span aria-hidden="true">{lineSource === 'transcription' && !captionPresentation.performance
                ? selectedLiveLanguageName : selectedLanguageName}</span> ▾
              <select
                value={
                  lineSource === 'transcription' && !captionPresentation.performance
                    ? selectedLiveLanguage
                    : selectedLanguageId
                }
                onChange={(event) => {
                  if (lineSource === 'transcription' && !captionPresentation.performance) {
                    setSelectedLiveLanguage(event.target.value)
                  } else {
                    if (languageKey.current) savePreference(languageKey.current, event.target.value)
                    setSelectedLanguageId(event.target.value)
                    setHasLanguageOverride(true)
                  }
                }}
                aria-label="切換語言"
              >
                {lineSource === 'transcription' && !captionPresentation.performance ? (
                  <>
                    <option value="source">{sourceLanguageLabel}</option>
                    {availableLiveTranslationLanguages.map((language) => (
                      <option key={language.code} value={language.code}>
                        {language.name}
                      </option>
                    ))}
                  </>
                ) : (
                  <>
                    {languages.map((language) => (
                      <option key={language.id} value={language.id}>
                        {language.name}
                      </option>
                    ))}
                  </>
                )}
              </select>
            </label>
          )}
          <ScreenAwake />
          <button type="button" title={expanded ? "離開全螢幕" : "全螢幕"} className="viewer-fullscreen-button" onClick={toggleFullscreen}
            aria-label="全螢幕檢視" aria-pressed={expanded}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d={expanded
                ? 'M3 9h6V3 M15 3v6h6 M21 15h-6v6 M9 21v-6H3'
                : 'M9 3H3v6 M15 3h6v6 M21 15v6h-6 M9 21H3v-6'} />
            </svg>
          </button>
        </div>

        {displayEnabled && musicActive && (
          <div
            className="viewer-music-banner viewer-music-banner--music"
            role="status"
            aria-live="polite"
          >
            <div className="viewer-music-banner-inner">
              <span className="viewer-music-label">音樂提示</span>
              <span className="viewer-music-text">{musicText}</span>
            </div>
          </div>
        )}

        {connectionIssue && hasLoadedState && (
          <div className="viewer-music-banner" role="status" aria-live="polite">
            <div className="viewer-music-banner-inner">
              <span className="viewer-music-label">連線狀態</span>
              <span className="viewer-music-text">{connectionIssue}</span>
            </div>
          </div>
        )}

        {lineSource === 'transcription' && displayEnabled && !captionPresentation.performance && (
          <div className="viewer-live-badge">
            {selectedLiveLanguage === 'source'
              ? transcriptionIsFinal
                ? '即時語音 最終稿'
                : '即時語音 草稿'
              : selectedLiveLanguageUi.live}
          </div>
        )}

      </header>

      {waitingMessage ? (
        <div className="no-session"><h2>{waitingMessage}</h2><p>控制端開始此場次後，字幕會自動顯示。</p></div>
      ) : isPrompter ? (
        <FollowPrompter enabled={hasLoadedState && displayEnabled} line={line} currentIndex={currentIndex}
          cueWindow={cueWindow} viewerToken={resolvedViewerToken} languageId={resolveAvailableLanguageId(languages, selectedLanguageId)}
          onFollowPosition={reportPrompterPosition} roleColorEnabled={roleColorEnabled} live={lineSource === 'transcription'}
          liveEntries={visibleLiveEntries} fontPercent={prompterFontPercent} />
      ) : lineSource === 'transcription' && displayEnabled && !captionPresentation.performance ? (
        <div className={liveFeedClassName} ref={liveFeedRef}>
          {visibleLiveEntries.map((liveEntry, index, entries) => {
            const isLatest = index === entries.length - 1
            const speakerClass =
              Number.isInteger(liveEntry.speakerId) && liveEntry.speakerId > 0
                ? ` viewer-speaker-${((liveEntry.speakerId - 1) % 6) + 1}`
                : ''
            return (
              <div
                key={liveEntry.id || `${index}-${liveEntry.displayText}`}
                className={`viewer-live-line${speakerClass}${
                  isLatest ? ' viewer-live-line-active' : ''
                }${
                  liveEntry.isFinal && isLatest
                    ? ' viewer-live-line-final'
                    : ''
                }`}
              >
                {liveEntry.displayText}
              </div>
            )
          })}
        </div>
      ) : (
        <CaptionSurface scope={`${resolvedViewerToken}:${mode}:${selectedLanguageId}`} enabled={hasLoadedState && displayEnabled}
          source={isStageDirection && lineSource !== 'transcription' ? 'direction' : lineSource}
          scriptRows={[{id: selectedLanguageId, text: scriptDisplayText}]} entryId={lineSource === 'transcription' ? liveEntries.at(-1)?.id || '' : line?.id || ''}
          liveRows={latestCaptionRows(liveEntries.length ? liveEntries : liveLines.map(text => ({text})),
            [{id: selectedLanguageId, source: effectiveLiveLanguage === 'source', code: effectiveLiveLanguage}])}
          color={lineSource === 'transcription' ? '' : roleColor} animation={captionPresentation.performance && captionPresentation.animation}
          className={textClass}/>

      )}
    </div>
  )
}

export default ViewerPage
