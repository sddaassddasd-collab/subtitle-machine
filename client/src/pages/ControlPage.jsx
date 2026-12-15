import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import QRCode from 'qrcode'
import RoleColorPicker from '../components/RoleColorPicker'
import ProjectorLanguageSettings from '../components/ProjectorLanguageSettings'
import RecordingsPanel from '../components/RecordingsPanel'
import ScriptRecognitionSettings from '../components/ScriptRecognitionSettings'
import MixedRecognitionSettings from '../components/MixedRecognitionSettings'
import PerformanceFollowPanel from '../components/PerformanceFollowPanel'
import WorkspaceDialog from '../components/WorkspaceDialog'
import {WORKSPACE_PANELS, TOOL_PANELS} from '../lib/controlWorkspace'
import { io } from 'socket.io-client'
import { ControlStatusSummary, ControlStatusDetails } from '../components/ControlStatus'
import AutoFollowHistory from '../components/AutoFollowHistory'
import ControlOutputPreview from '../components/ControlOutputPreview'
import RecognitionPreview from '../components/RecognitionPreview'
import RecognitionBriefSettings from '../components/RecognitionBriefSettings'
import {APP_BUILD} from '../lib/build-info'
import {CaptureSession} from '../lib/capture-session'
import {CaptureHealthOutbox} from '../lib/capture-health'
import {useCueWindow} from '../lib/useCueWindow'
import {resolveControlPosition} from '../lib/control-position'
import {
  areProjectorLayoutsEqual,
  normalizeProjectorDisplayMode,
  normalizeProjectorLanguageMode,
  normalizeProjectorLayout,
  normalizeProjectorRevision,
  PROJECTOR_DISPLAY_MODES,
  PROJECTOR_LANGUAGE_MODES,
  resolveLanguageDisplayList,
  resolveLineText,
  roleToColor,
} from '../lib/displayPayload'

const storageKeys = {
  apiKey: 'subtitleMachineApiKey',
  rememberKey: 'subtitleMachineRememberKey',
  scriptParseModel: 'subtitleMachineScriptParseModel',
}

const DEFAULT_SCRIPT_PARSE_MODEL = 'gpt-4o-mini'
const SUBTITLE_CONTROL_MODES = Object.freeze({
  MANUAL: 'manual',
  AUTO: 'auto',
})
const SCRIPT_PARSE_MODEL_OPTIONS = Object.freeze([
  {
    id: 'gpt-4o-mini',
    name: 'GPT-4o mini',
    description: '速度快、成本低，適合日常拆解',
  },
  {
    id: 'gpt-4o',
    name: 'GPT-4o',
    description: '品質較穩，適合複雜劇本',
  },
  {
    id: 'gpt-5.5',
    name: 'GPT-5.5',
    description: '最新模型，適合高品質拆解',
  },
])
const ALLOWED_SCRIPT_PARSE_MODELS = new Set(
  SCRIPT_PARSE_MODEL_OPTIONS.map((model) => model.id),
)
const DEFAULT_TRANSCRIPTION_MODEL = 'gpt-4o-transcribe'
const DEFAULT_TRANSCRIPTION_PROVIDER = 'deepgram'
const TRANSCRIPTION_PROVIDERS = new Set(['deepgram', 'openai'])
const PRIMARY_ONLY_OPTION_ID = '__primary_only__'
const ALL_LANGUAGES_OPTION_ID = '__all_languages__'
const NEW_ROLE_OPTION_ID = '__new_role__'
const DEFAULT_MUSIC_TEXT = '此處有音樂'
const MAX_MUSIC_TEXT_CHARS = 80
const ControlSection = ({ title, defaultOpen = false, panel, activePanel, children }) => {
  const [open, setOpen] = useState(defaultOpen)
  const visible = !panel || (Array.isArray(panel) ? panel.includes(activePanel) : panel === activePanel)
  useEffect(() => { if (visible) setOpen(true) }, [visible])

  return (
    <section hidden={!visible} className={`control-section ${open ? 'is-open' : ''}`}>
      <button
        type="button"
        className="control-section-summary"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>{title}</span>
        <span aria-hidden="true">{open ? '-' : '+'}</span>
      </button>
      {open && <div className="control-section-body">{children}</div>}
    </section>
  )
}

const DEFAULT_TRANSCRIPTION_STATE = {
  active: false,
  status: 'idle',
  text: '',
  recognitionPreview: null,
  isFinal: true,
  language: null,
  model: DEFAULT_TRANSCRIPTION_MODEL,
  provider: DEFAULT_TRANSCRIPTION_PROVIDER,
  transcriptionContext: '',
  backgroundFollow: false,
  semanticSegmentationEnabled: true,
  dualChannelEnabled: true,
  speakerRecognitionEnabled: false,
  error: '',
  lastSpeechStartedAt: null,
  lastInterimAt: null,
  lastFinalAt: null,
  updatedAt: null,
  translationLanguages: [],
  allowedTranslationLanguageCodes: [],
  translationDemand: {},
  translationStatus: {},
  sourceLanguages: [
    { code: 'zh-TW', name: '繁體中文（台灣）' },
    { code: 'en', name: 'English' },
    { code: 'ja', name: '日本語' },
    { code: 'ko', name: '한국어' },
    { code: 'es', name: 'Español' },
    { code: 'fr', name: 'Français' },
    { code: 'de', name: 'Deutsch' },
  ],
}

const DEFAULT_AUTO_FOLLOW_STATE = {
  status: 'idle',
  listening: false,
  started: false,
  located: false,
  progress: 0,
  progressIndex: null,
  manualPositionIndex: null,
  preparedIndex: null,
  openingHint: '',
  candidates: [],
  sequenceIndex: null,
  correctionStatus: 'searching',
  correctionCandidates: [],
  lastAudioLevel: 0,
  lastAudioAt: null,
  triggerThreshold: 0.04,
  releaseThreshold: 0.018,
  lastOnsetAt: null,
  lastAdvancedAt: null,
  lastVerifiedAt: null,
  lastHeardText: '',
  lastCandidateIndex: null,
  lastCandidateText: '',
  confidence: null,
  message: '',
  updatedAt: null,
}

const normalizeAutoFollowState = (raw) => {
  if (!raw || typeof raw !== 'object') {
    return DEFAULT_AUTO_FOLLOW_STATE
  }

  return {
    ...DEFAULT_AUTO_FOLLOW_STATE,
    ...raw,
    status:
      typeof raw.status === 'string' && raw.status.trim().length > 0
        ? raw.status
        : 'idle',
    listening: raw.listening === true,
    started: raw.started === true,
    lastAudioLevel:
      typeof raw.lastAudioLevel === 'number' && Number.isFinite(raw.lastAudioLevel)
        ? raw.lastAudioLevel
        : 0,
    lastAudioAt:
      typeof raw.lastAudioAt === 'number' && Number.isFinite(raw.lastAudioAt)
        ? raw.lastAudioAt
        : null,
    triggerThreshold:
      typeof raw.triggerThreshold === 'number' && Number.isFinite(raw.triggerThreshold)
        ? raw.triggerThreshold
        : DEFAULT_AUTO_FOLLOW_STATE.triggerThreshold,
    releaseThreshold:
      typeof raw.releaseThreshold === 'number' && Number.isFinite(raw.releaseThreshold)
        ? raw.releaseThreshold
        : DEFAULT_AUTO_FOLLOW_STATE.releaseThreshold,
    lastHeardText:
      typeof raw.lastHeardText === 'string' ? raw.lastHeardText : '',
    lastCandidateText:
      typeof raw.lastCandidateText === 'string' ? raw.lastCandidateText : '',
    lastCandidateIndex: Number.isInteger(raw.lastCandidateIndex)
      ? raw.lastCandidateIndex
      : null,
    confidence:
      typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)
        ? raw.confidence
        : null,
    message: typeof raw.message === 'string' ? raw.message : '',
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
        ? raw.updatedAt
        : null,
  }
}

const PROJECTOR_FONT_STEP = 5
const PROJECTOR_WIDTH_STEP = 5
const PROJECTOR_POSITION_STEP = 1
const PROJECTOR_LAYOUT_INPUT_FIELDS = Object.freeze([
  'fontSizePercent',
  'widthPercent',
])
const PROJECTOR_LAYOUT_INPUT_PATTERN = /^[+-]?\d+$/
const PROJECTOR_REPEAT_START_DELAY_MS = 320
const PROJECTOR_REPEAT_INTERVAL_MS = 85
const CUE_CONFIRM_TIMEOUT_MS = 2000
const TRANSCRIPTION_CONTEXT_SAVE_DELAY_MS = 500

const normalizeTranscriptionState = (raw) => {
  if (!raw || typeof raw !== 'object') {
    return DEFAULT_TRANSCRIPTION_STATE
  }

  return {
    ...DEFAULT_TRANSCRIPTION_STATE,
    ...raw,
    active: Boolean(raw.active),
    backgroundFollow: raw.backgroundFollow === true,
    text: typeof raw.text === 'string' ? raw.text : '',
    isFinal: raw.isFinal !== false,
    error: typeof raw.error === 'string' ? raw.error : '',
    status:
      typeof raw.status === 'string' && raw.status.trim().length > 0
        ? raw.status
        : 'idle',
    model:
      typeof raw.model === 'string' && raw.model.trim().length > 0
        ? raw.model.trim()
        : DEFAULT_TRANSCRIPTION_MODEL,
    provider:
      typeof raw.provider === 'string' &&
      TRANSCRIPTION_PROVIDERS.has(raw.provider.trim().toLowerCase())
        ? raw.provider.trim().toLowerCase()
        : DEFAULT_TRANSCRIPTION_PROVIDER,
    language:
      typeof raw.language === 'string' && raw.language.trim().length > 0
        ? raw.language
        : null,
    transcriptionContext:
      typeof raw.transcriptionContext === 'string'
        ? raw.transcriptionContext
        : '',
    scriptVocabulary: Array.isArray(raw.scriptVocabulary) ? raw.scriptVocabulary.filter(word => typeof word === 'string') : [],
    acousticDiagnostics: raw.acousticDiagnostics === true,
    semanticFollow: raw.semanticFollow === true,
    semanticSegmentationEnabled: raw.semanticSegmentationEnabled !== false,
    dualChannelEnabled: raw.dualChannelEnabled !== false,
    speakerRecognitionEnabled: raw.speakerRecognitionEnabled === true,
    lastSpeechStartedAt:
      typeof raw.lastSpeechStartedAt === 'number' &&
      Number.isFinite(raw.lastSpeechStartedAt)
        ? raw.lastSpeechStartedAt
        : null,
    lastInterimAt:
      typeof raw.lastInterimAt === 'number' && Number.isFinite(raw.lastInterimAt)
        ? raw.lastInterimAt
        : null,
    lastFinalAt:
      typeof raw.lastFinalAt === 'number' && Number.isFinite(raw.lastFinalAt)
        ? raw.lastFinalAt
        : null,
    translationLanguages: Array.isArray(raw.translationLanguages)
      ? raw.translationLanguages
      : [],
    allowedTranslationLanguageCodes: Array.isArray(
      raw.allowedTranslationLanguageCodes,
    )
      ? raw.allowedTranslationLanguageCodes
      : Array.isArray(raw.translationLanguages)
        ? raw.translationLanguages
            .map((language) => language?.code)
            .filter(Boolean)
        : [],
    translationDemand:
      raw.translationDemand && typeof raw.translationDemand === 'object'
        ? raw.translationDemand
        : {},
    translationStatus:
      raw.translationStatus && typeof raw.translationStatus === 'object'
        ? raw.translationStatus
        : {},
    sourceLanguages: Array.isArray(raw.sourceLanguages)
      ? raw.sourceLanguages
      : DEFAULT_TRANSCRIPTION_STATE.sourceLanguages,
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
        ? raw.updatedAt
        : null,
  }
}

const isLineMarkedMusic = (line) =>
  Boolean(line && typeof line === 'object' && line.music === true)

const createMusicCueId = () =>
  `music-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`

const getMusicCueId = (line) =>
  isLineMarkedMusic(line) && typeof line.musicCueId === 'string'
    ? line.musicCueId.trim()
    : ''

const getMusicText = (line) => {
  if (!isLineMarkedMusic(line)) return ''
  const text = typeof line.musicText === 'string' ? line.musicText.trim() : ''
  return text || DEFAULT_MUSIC_TEXT
}

const normalizeMusicCueRuns = (sourceLines) => {
  const seenCueIds = new Set()
  let previousOriginalCueId = ''
  let assignedCueId = ''

  return sourceLines.map((line) => {
    if (!isLineMarkedMusic(line)) {
      previousOriginalCueId = ''
      assignedCueId = ''
      return line && typeof line === 'object'
        ? { ...line, music: false, musicCueId: null, musicText: '' }
        : line
    }

    const originalCueId = getMusicCueId(line) || createMusicCueId()
    if (originalCueId !== previousOriginalCueId) {
      assignedCueId = seenCueIds.has(originalCueId)
        ? createMusicCueId()
        : originalCueId
      seenCueIds.add(originalCueId)
      seenCueIds.add(assignedCueId)
    }
    previousOriginalCueId = originalCueId
    return {
      ...line,
      music: true,
      musicCueId: assignedCueId,
      musicText: getMusicText(line),
    }
  })
}

const applyLineMusicState = (
  sourceLines,
  index,
  music,
  { musicCueId = '', musicText = DEFAULT_MUSIC_TEXT } = {},
) =>
  normalizeMusicCueRuns(sourceLines.map((line, lineIndex) => {
    if (lineIndex !== index) return line
    if (line && typeof line === 'object') {
      return {
        ...line,
        music,
        musicCueId: music ? musicCueId || createMusicCueId() : null,
        musicText: music ? musicText || DEFAULT_MUSIC_TEXT : '',
      }
    }
    return {
      text: typeof line === 'string' ? line : '',
      type: 'dialogue',
      music,
      musicCueId: music ? musicCueId || createMusicCueId() : null,
      musicText: music ? musicText || DEFAULT_MUSIC_TEXT : '',
    }
  }))

const applyMusicRangeState = (
  sourceLines,
  startIndex,
  endIndex,
  music,
  { musicCueId = '', musicText = DEFAULT_MUSIC_TEXT } = {},
) => {
  const rangeStart = Math.min(startIndex, endIndex)
  const rangeEnd = Math.max(startIndex, endIndex)
  const nextCueId = music ? musicCueId || createMusicCueId() : null
  return normalizeMusicCueRuns(sourceLines.map((line, index) => {
    if (index < rangeStart || index > rangeEnd) return line
    if (line && typeof line === 'object') {
      return {
        ...line,
        music,
        musicCueId: nextCueId,
        musicText: music ? musicText || DEFAULT_MUSIC_TEXT : '',
      }
    }
    return {
      text: typeof line === 'string' ? line : '',
      type: 'dialogue',
      music,
      musicCueId: nextCueId,
      musicText: music ? musicText || DEFAULT_MUSIC_TEXT : '',
    }
  }))
}

const clampLineIndex = (index, lineCount) => {
  if (!Number.isFinite(index) || lineCount <= 0) return 0
  return Math.min(Math.max(Math.trunc(index), 0), lineCount - 1)
}

const normalizeEditableSegment = (text, { trim = true } = {}) => {
  const cleaned = (text ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\u200b/g, '')
    .replace(/\r\n?/g, '\n')
  return trim ? cleaned.trim() : cleaned
}

const normalizeRoleInput = (text) => {
  const normalized = normalizeEditableSegment(text)
    .replace(/\n/g, ' ')
    .replace(/[：:]$/u, '')
    .trim()
  return normalized ? normalized.slice(0, 48) : ''
}

const getCollapsedLineSelectionContext = (node) => {
  if (!node || node.selectionStart !== node.selectionEnd) return null
  const text = normalizeEditableSegment(node.value, { trim: false })
  const caretOffset = node.selectionStart
  return {
    caretOffset,
    normalizedFull: normalizeEditableSegment(text),
    beforeText: normalizeEditableSegment(text.slice(0, caretOffset)),
    afterText: normalizeEditableSegment(text.slice(caretOffset)),
  }
}

const joinLineTextFragments = (leftText, rightText) => {
  const left = normalizeEditableSegment(leftText)
  const right = normalizeEditableSegment(rightText)
  if (!left) return right
  if (!right) return left

  const lastChar = left.slice(-1)
  const firstChar = right.charAt(0)
  const needsSpace =
    /[\p{L}\p{N}]/u.test(lastChar) &&
    /[\p{L}\p{N}]/u.test(firstChar) &&
    !/[\p{Script=Han}]/u.test(lastChar) &&
    !/[\p{Script=Han}]/u.test(firstChar)

  return needsSpace ? `${left} ${right}` : `${left}${right}`
}

const mergeLineTranslations = (previousTranslations, currentTranslations) => {
  const translationIds = new Set([
    ...Object.keys(previousTranslations || {}),
    ...Object.keys(currentTranslations || {}),
  ])
  const merged = {}
  translationIds.forEach((languageId) => {
    merged[languageId] = joinLineTextFragments(
      previousTranslations?.[languageId] || '',
      currentTranslations?.[languageId] || '',
    )
  })
  return merged
}

const mergeLineRecords = (previousLine, currentLine, currentTextOverride = null) => {
  const previousText =
    typeof previousLine === 'object' && previousLine
      ? previousLine.text || ''
      : typeof previousLine === 'string'
        ? previousLine
        : ''
  const currentText =
    typeof currentTextOverride === 'string'
      ? currentTextOverride
      : typeof currentLine === 'object' && currentLine
        ? currentLine.text || ''
        : typeof currentLine === 'string'
          ? currentLine
          : ''
  const mergedText = joinLineTextFragments(previousText, currentText)
  const mergedTranslations = mergeLineTranslations(
    previousLine?.translations,
    currentLine?.translations,
  )
  const mergedMusicSource = isLineMarkedMusic(previousLine)
    ? previousLine
    : currentLine

  return {
    ...(previousLine && typeof previousLine === 'object' ? previousLine : {}),
    text: mergedText,
    type:
      previousLine && typeof previousLine === 'object' && previousLine.type === 'direction'
        ? 'direction'
        : 'dialogue',
    music: isLineMarkedMusic(previousLine) || isLineMarkedMusic(currentLine),
    musicCueId: getMusicCueId(mergedMusicSource) || null,
    musicText: getMusicText(mergedMusicSource),
    role:
      previousLine && typeof previousLine === 'object' && previousLine.role
        ? previousLine.role
        : currentLine?.role || null,
    translations: {
      ...mergedTranslations,
      primary: mergedText,
    },
  }
}

const getLineLanguageText = (line, languageId = 'primary') => {
  if (!line) return ''
  if (languageId === 'primary') {
    return typeof line === 'object' && line ? line.text || '' : typeof line === 'string' ? line : ''
  }
  if (
    typeof line === 'object' &&
    line &&
    line.translations &&
    typeof line.translations[languageId] === 'string'
  ) {
    return line.translations[languageId]
  }
  return ''
}

const lineHasAnyLanguageText = (line) => {
  if (!line || typeof line !== 'object') return false
  if (typeof line.text === 'string' && line.text.trim().length > 0) {
    return true
  }

  return Object.values(line.translations || {}).some(
    (value) => typeof value === 'string' && value.trim().length > 0,
  )
}

const createBlankLineRecord = (
  languages,
  {
    type = 'dialogue',
    music = false,
    musicCueId = '',
    musicText = DEFAULT_MUSIC_TEXT,
    role = null,
    languageId = 'primary',
    text = '',
  } = {},
) => {
  const normalizedText = typeof text === 'string' ? text : ''
  const primaryText = languageId === 'primary' ? normalizedText : ''

  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    text: primaryText,
    type,
    music,
    musicCueId: music ? musicCueId || createMusicCueId() : null,
    musicText: music ? musicText || DEFAULT_MUSIC_TEXT : '',
    role: type === 'direction' ? null : role,
    translations: {
      ...buildBlankTranslations(languages),
      primary: primaryText,
      [languageId]: normalizedText,
    },
  }
}

const updateLineLanguageText = (line, languageId, nextText) => {
  const currentPrimaryText = getLineLanguageText(line, 'primary')
  const baseLine =
    line && typeof line === 'object'
      ? line
      : {
          text: currentPrimaryText,
          type: 'dialogue',
          music: false,
          role: null,
          translations: { primary: currentPrimaryText },
        }

  const nextPrimaryText = languageId === 'primary' ? nextText : currentPrimaryText

  return {
    ...baseLine,
    text: nextPrimaryText,
    translations: {
      ...(baseLine.translations || {}),
      primary: nextPrimaryText,
      [languageId]: nextText,
    },
  }
}

const updateLineRole = (line, nextRole) => {
  if (!line || typeof line !== 'object') return line
  if (line.type === 'direction') {
    return { ...line, role: null }
  }

  const normalizedRole = normalizeRoleInput(nextRole)
  return {
    ...line,
    role: normalizedRole || null,
  }
}

const applyLineRoleUpdate = (sourceLines, index, nextRole) => {
  if (!Array.isArray(sourceLines) || index < 0 || index >= sourceLines.length) {
    return sourceLines
  }

  const next = [...sourceLines]
  next[index] = updateLineRole(next[index], nextRole)
  return next
}

const applyLineLanguageTextUpdate = (sourceLines, index, languageId, nextText) => {
  if (!Array.isArray(sourceLines) || index < 0 || index >= sourceLines.length) {
    return sourceLines
  }
  const next = [...sourceLines]
  next[index] = updateLineLanguageText(next[index], languageId, nextText)
  return next
}

const applyLineLanguageMergeIntoPrevious = (
  sourceLines,
  index,
  languageId,
  currentTextOverride = null,
) => {
  if (!Array.isArray(sourceLines) || index <= 0 || index >= sourceLines.length) {
    return {
      lines: sourceLines,
      removedCurrentLine: false,
    }
  }

  if (languageId === 'primary') {
    const next = [...sourceLines]
    next.splice(
      index - 1,
      2,
      mergeLineRecords(next[index - 1], next[index], currentTextOverride),
    )
    return {
      lines: next,
      removedCurrentLine: true,
    }
  }

  const next = [...sourceLines]
  const previousLine = next[index - 1]
  const currentLine = next[index]
  const previousText = getLineLanguageText(previousLine, languageId)
  const currentText =
    typeof currentTextOverride === 'string'
      ? currentTextOverride
      : getLineLanguageText(currentLine, languageId)

  next[index - 1] = updateLineLanguageText(
    previousLine,
    languageId,
    joinLineTextFragments(previousText, currentText),
  )

  const clearedCurrentLine = updateLineLanguageText(currentLine, languageId, '')
  if (lineHasAnyLanguageText(clearedCurrentLine)) {
    next[index] = clearedCurrentLine
    return {
      lines: next,
      removedCurrentLine: false,
    }
  }

  next.splice(index, 1)
  return {
    lines: next,
    removedCurrentLine: true,
  }
}

const applyLineLanguageSuffixMoveToNext = (
  sourceLines,
  index,
  languageId,
  beforeText,
  afterText,
  languages,
) => {
  if (!Array.isArray(sourceLines) || index < 0 || index >= sourceLines.length) {
    return {
      lines: sourceLines,
      insertedLine: false,
    }
  }

  const next = [...sourceLines]
  const currentLine = next[index]
  next[index] = updateLineLanguageText(currentLine, languageId, beforeText)

  if (index + 1 < next.length) {
    const nextLine = next[index + 1]
    next[index + 1] = updateLineLanguageText(
      nextLine,
      languageId,
      joinLineTextFragments(afterText, getLineLanguageText(nextLine, languageId)),
    )
    return {
      lines: next,
      insertedLine: false,
    }
  }

  next.push(
    createBlankLineRecord(languages, {
      type:
        typeof currentLine === 'object' && currentLine?.type === 'direction'
          ? 'direction'
          : 'dialogue',
      music: isLineMarkedMusic(currentLine),
      musicCueId: getMusicCueId(currentLine),
      musicText: getMusicText(currentLine),
      role: currentLine?.role || null,
      languageId,
      text: afterText,
    }),
  )
  return {
    lines: next,
    insertedLine: true,
  }
}

const shouldRemoveLineAfterLanguageUpdate = (line, languageId, nextText) => {
  if (!line || typeof line !== 'object') return false
  const nextLine = updateLineLanguageText(line, languageId, nextText)
  return !lineHasAnyLanguageText(nextLine)
}

const applyLineLanguageClearAndShiftUp = (sourceLines, index, languageId) => {
  if (
    !Array.isArray(sourceLines) ||
    languageId === 'primary' ||
    index < 0 ||
    index >= sourceLines.length
  ) {
    return {
      lines: sourceLines,
      removedLineIndex: -1,
    }
  }

  const next = [...sourceLines]
  for (let lineIndex = index; lineIndex < next.length - 1; lineIndex += 1) {
    next[lineIndex] = updateLineLanguageText(
      next[lineIndex],
      languageId,
      getLineLanguageText(next[lineIndex + 1], languageId),
    )
  }

  const lastIndex = next.length - 1
  next[lastIndex] = updateLineLanguageText(next[lastIndex], languageId, '')
  if (lineHasAnyLanguageText(next[lastIndex])) {
    return {
      lines: next,
      removedLineIndex: -1,
    }
  }

  next.pop()
  return {
    lines: next,
    removedLineIndex: lastIndex,
  }
}

const buildBlankTranslations = (languages) => {
  const entries = Array.isArray(languages) ? languages : []
  const blank = entries.reduce((accumulator, language) => {
    if (!language?.id) return accumulator
    accumulator[language.id] = ''
    return accumulator
  }, {})

  if (!Object.prototype.hasOwnProperty.call(blank, 'primary')) {
    blank.primary = ''
  }

  return blank
}

const getEditingCellKey = (index, languageId) => `${index}:${languageId}`
const getLineDraftKey = (lineId, languageId) => `${lineId}:${languageId}`

const EditableSubtitleText = ({
  text,
  lineId,
  isEditing,
  className,
  onClick,
  onDoubleClick,
  onBlur,
  onInput,
  onCompositionStart,
  onCompositionEnd,
  onKeyDown,
}) => {
  const nodeRef = useRef(null)
  const wasEditingRef = useRef(false)

  useLayoutEffect(() => {
    const node = nodeRef.current
    if (!node) return

    if (!isEditing) {
      if (node.textContent !== text) node.textContent = text
      wasEditingRef.current = false
      return
    }

    if (wasEditingRef.current) return
    wasEditingRef.current = true
    node.value = text
    node.focus()
    node.setSelectionRange(text.length, text.length)
    node.style.height = 'auto'
    node.style.height = `${node.scrollHeight + 2}px`
  }, [isEditing, text])

  if (isEditing) return (
    <textarea
      ref={nodeRef}
      data-line-id={lineId}
      aria-label="編輯字幕；Shift＋Enter 換行，Enter 拆格"
      className={className}
      defaultValue={text}
      rows={1}
      spellCheck={false}
      onClick={onClick}
      onBlur={onBlur}
      onInput={(event) => {
        event.currentTarget.style.height = 'auto'
        event.currentTarget.style.height = `${event.currentTarget.scrollHeight + 2}px`
        onInput(event)
      }}
      onCompositionStart={onCompositionStart}
      onCompositionEnd={onCompositionEnd}
      onKeyDown={onKeyDown}
    />
  )

  return (
    <div
      ref={nodeRef}
      data-line-id={lineId}
      className={className}
      contentEditable={Boolean(isEditing)}
      suppressContentEditableWarning
      spellCheck={false}
      tabIndex={0}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onBlur={onBlur}
      onInput={onInput}
      onCompositionStart={onCompositionStart}
      onCompositionEnd={onCompositionEnd}
      onKeyDown={onKeyDown}
    />
  )
}

const formatStatusTimestamp = (timestamp) => {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return ''
  return new Date(timestamp).toLocaleString('zh-TW', { hour12: false })
}

const formatRelativeSeconds = (timestamp) => {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '尚未收到'
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000))
  if (seconds <= 0) return '剛剛'
  return `${seconds} 秒前`
}

const safeFiniteNumber = (value, fallback = 0) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

const formatMutationErrorMessage = (data, fallbackMessage = '操作失敗') => {
  const message = data?.details || data?.error || fallbackMessage
  const diagnostics =
    data?.diagnostics && typeof data.diagnostics === 'object'
      ? data.diagnostics
      : null
  if (!diagnostics) return message

  const diagnosticLines = [
    `code: ${data?.code || 'UNKNOWN'}`,
    `operationLabel: ${diagnostics.operationLabel ?? ''}`,
    `expectedLineCount: ${diagnostics.expectedLineCount ?? ''}`,
    `targetCellId: ${diagnostics.targetCellId ?? ''}`,
    `selectedCellId: ${diagnostics.selectedCellId ?? ''}`,
    `selectedCellMatchesTarget: ${diagnostics.selectedCellMatchesTarget ?? ''}`,
    `cellLineCount: ${diagnostics.cellLineCount ?? ''}`,
    `sessionLineCount: ${diagnostics.sessionLineCount ?? ''}`,
    `payloadLineCount: ${diagnostics.payloadLineCount ?? ''}`,
    `sessionId: ${diagnostics.sessionId ?? ''}`,
    `selectedCellCount: ${diagnostics.selectedCellCount ?? ''}`,
  ]

  return `${message}\n${diagnosticLines.join('\n')}`
}

const ControlPage = () => {
  const navigate = useNavigate()
  const params = useParams()

  const [user, setUser] = useState(null)
  const [authReady, setAuthReady] = useState(false)
  const sessionId =
    typeof params.sessionId === 'string' && params.sessionId.trim()
      ? params.sessionId.trim()
      : ''
  const [sessionMeta, setSessionMeta] = useState(null)
  const activityEnded = sessionMeta?.status === 'ended'
  const [changingAccess, setChangingAccess] = useState(false)
  const [recognitionLanguageHints, setRecognitionLanguageHints] = useState([])
  const [output, setOutput] = useState(null)
  const [lines, setLines] = useState([])
  const linesRef = useRef(lines)
  const positionCellIdRef = useRef('')
  linesRef.current = lines
  const [currentIndex, setCurrentIndex] = useState(0)
  const [displayEnabled, setDisplayEnabled] = useState(true)
  const [scriptEndStop, setScriptEndStop] = useState({enabled: false, phrase: ''})
  const [keepBackgroundFollow, setKeepBackgroundFollow] = useState(false)
  const [silenceTimeout, setSilenceTimeout] = useState({enabled: false, minutes: 5})
  const [stageDirectionsAsDialogue, setStageDirectionsAsDialogue] = useState(false)
  const [roleColorEnabled, setRoleColorEnabled] = useState(true)
  const [projectorLayout, setProjectorLayout] = useState(() =>
    normalizeProjectorLayout(),
  )
  const [projectorLayoutInputDrafts, setProjectorLayoutInputDrafts] =
    useState(() => {
      const initialLayout = normalizeProjectorLayout()
      return {
        fontSizePercent: String(initialLayout.fontSizePercent),
        widthPercent: String(initialLayout.widthPercent),
      }
    })
  const [projectorDisplayMode, setProjectorDisplayMode] = useState(
    PROJECTOR_DISPLAY_MODES.SCRIPT,
  )
  const [projectorLanguagesSaving, setProjectorLanguagesSaving] = useState(false)
  const [projectorLanguageMode, setProjectorLanguageMode] = useState(
    PROJECTOR_LANGUAGE_MODES.SINGLE,
  )
  const [historyState, setHistoryState] = useState({
    canUndo: false,
    canRedo: false,
  })
  const [transcription, setTranscription] = useState(
    DEFAULT_TRANSCRIPTION_STATE,
  )
  const [autoFollow, setAutoFollow] = useState(DEFAULT_AUTO_FOLLOW_STATE)
  const [micDiagnostics, setMicDiagnostics] = useState({
    active: false,
    socketConnected: false,
    lastLevel: 0,
    lastSentAt: null,
    lastHeardAt: null,
    lastAckAt: null,
    lastAckLevel: 0,
    lastRejectReason: '',
  })
  const [audioDiagnosticsOpen, setAudioDiagnosticsOpen] = useState(false)
  const [activePanel, setActivePanel] = useState(null)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [captionSwitching, setCaptionSwitching] = useState(false)
  const [liveLanguage, setLiveLanguage] = useState('')
  const toolsRef = useRef(null)
  useEffect(() => {
    if (!toolsOpen) return
    const close = event => {
      if (event.key === 'Escape' || (event.type === 'pointerdown' && !toolsRef.current?.contains(event.target))) setToolsOpen(false)
    }
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', close)
    return () => {document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close)}
  }, [toolsOpen])
  const [status, setStatus] = useState({ kind: 'info', message: '' })
  const [apiKey, setApiKey] = useState(() => {
    if (typeof window === 'undefined') return ''
    return window.localStorage.getItem(storageKeys.apiKey) || ''
  })
  const [rememberKey, setRememberKey] = useState(() => {
    if (typeof window === 'undefined') return false
    return window.localStorage.getItem(storageKeys.rememberKey) === 'true'
  })
  const [scriptParseModel, setScriptParseModel] = useState(() => {
    if (typeof window === 'undefined') return DEFAULT_SCRIPT_PARSE_MODEL
    const stored = window.localStorage.getItem(storageKeys.scriptParseModel)
    return ALLOWED_SCRIPT_PARSE_MODELS.has(stored)
      ? stored
      : DEFAULT_SCRIPT_PARSE_MODEL
  })
  const [draftInputs, setDraftInputs] = useState({})
  const [parsingPrimary, setParsingPrimary] = useState(false)
  const [parsingLanguageId, setParsingLanguageId] = useState('')
  const alignmentRequestRef = useRef(null)
  const [alignmentPhase, setAlignmentPhase] = useState('')
  const [confirmingAlignmentKey, setConfirmingAlignmentKey] = useState('')
  const [clearingSubtitles, setClearingSubtitles] = useState(false)
  const [comparisonLanguageId, setComparisonLanguageId] = useState('')
  const [editingModeEnabled, setEditingModeEnabled] = useState(false)
  const editingModeEnabledRef = useRef(editingModeEnabled)
  editingModeEnabledRef.current = editingModeEnabled
  const [editingCell, setEditingCell] = useState(null)
  const pendingLineSaveRef = useRef(Promise.resolve(true))
  const [roleEditor, setRoleEditor] = useState(null)
  const [musicRangeAnchorLineId, setMusicRangeAnchorLineId] = useState(null)
  const [liveCurrentIndex, setLiveCurrentIndex] = useState(0)
  const liveCurrentIndexRef = useRef(0)
  const liveLineIdRef = useRef(null)
  const lineInsertionAnchorIdRef = useRef(null)
  const pendingCueRequestRef = useRef(null)
  const [pendingIndex, setPendingIndex] = useState(null)
  const [controlLink, setControlLink] = useState('syncing')
  const controlReady = useRef(false)
  const [saveState, setSaveState] = useState('loading')
  const [showBackups, setShowBackups] = useState([])
  const [audienceCount, setAudienceCount] = useState(0)
  const [serverLoad, setServerLoad] = useState(null)
  const connected = controlLink === 'ready'
  const invalidateCue = useCallback(() => {
    pendingCueRequestRef.current = null
    setPendingIndex(null)
  }, [])
  const [cueScrollRequest, setCueScrollRequest] = useState(null)
  const [rightPanelCollapsed, setRightPanelCollapsed] = useState(() => window.innerWidth < 900)
  const [qrCodeUrl, setQrCodeUrl] = useState('')
  const [viewerAliasInput, setViewerAliasInput] = useState('')
  const [programTitleInput, setProgramTitleInput] = useState('')
  const [importingSessionBackup, setImportingSessionBackup] = useState(false)
  const [simpleImportLanguageId, setSimpleImportLanguageId] = useState('')
  const socketRef = useRef(null)
  const jsonInputRef = useRef(null)
  const simpleLanguageInputRef = useRef(null)
  const sessionBackupInputRef = useRef(null)
  const lineDraftsRef = useRef({})
  const musicCueTextDraftsRef = useRef({})
  const composingLineDraftsRef = useRef(new Set())
  const scriptListRef = useRef(null)
  const rowRefs = useRef([])
  const serverDraftInputsRef = useRef({})
  const pendingLineClickTimeoutRef = useRef(null)
  const skipBlurRef = useRef(new Set())
  const lastTranscriptionErrorRef = useRef('')
  const transcriptionContextDraftRef = useRef('')
  const transcriptionContextDirtyRef = useRef(false)
  const transcriptionContextRevisionRef = useRef(0)
  const transcriptionContextSaveTimerRef = useRef(null)
  const projectorRevisionRef = useRef(0)
  const projectorLayoutDirtyRef = useRef(false)
  const projectorLayoutDraftRef = useRef(normalizeProjectorLayout())
  const activeProjectorLayoutInputRef = useRef(null)
  const projectorDisplayModeDirtyRef = useRef(false)
  const projectorDisplayModeDraftRef = useRef(PROJECTOR_DISPLAY_MODES.SCRIPT)
  const autoStartedTranscriptionRef = useRef(false)
  const projectorStartedTranscriptionRef = useRef(false)
  const projectorRepeatRef = useRef({
    startTimer: null,
    repeatTimer: null,
  })

  const requestCueScroll = useCallback((lineId, editing = false) => {
    if (!lineId) return
    setCueScrollRequest((previous) => ({
      lineId,
      editing,
      revision: (previous?.revision || 0) + 1,
    }))
  }, [])
  const [captureRecovery] = useState(() => new CaptureSession())
  const captureStateRef = useRef(captureRecovery)
  const [captureOwnerId] = useState(() => crypto.randomUUID())
  const captureHealthRef = useRef(null)
  const captureRunRef = useRef(null)
  useEffect(() => { captureRunRef.current = autoFollow.history?.runId || null }, [autoFollow.history?.runId])
  useEffect(() => {
    let storage
    try { storage = window.sessionStorage } catch { /* use the bounded memory outbox */ }
    const outbox = new CaptureHealthOutbox(sessionId, {storage})
    captureHealthRef.current = outbox
    captureRecovery.report = data => outbox.add({runId: captureRunRef.current || '', captureId: captureRecovery.captureId || '', ...data})
    void outbox.flush()
    return () => {void outbox.flush(); captureHealthRef.current = null}
  }, [captureRecovery, sessionId])
  const projectorLayoutInputValues = useMemo(
    () => ({
      fontSizePercent: String(projectorLayout.fontSizePercent),
      widthPercent: String(projectorLayout.widthPercent),
    }),
    [projectorLayout.fontSizePercent, projectorLayout.widthPercent],
  )

  const clearProjectorRepeat = useCallback(() => {
    const repeatState = projectorRepeatRef.current
    if (repeatState.startTimer) {
      window.clearTimeout(repeatState.startTimer)
      repeatState.startTimer = null
    }
    if (repeatState.repeatTimer) {
      window.clearInterval(repeatState.repeatTimer)
      repeatState.repeatTimer = null
    }
  }, [])

  useEffect(() => {
    setProjectorLayoutInputDrafts((previousDrafts) => {
      let changed = false
      const nextDrafts = { ...previousDrafts }

      PROJECTOR_LAYOUT_INPUT_FIELDS.forEach((field) => {
        if (activeProjectorLayoutInputRef.current === field) return

        const nextValue = projectorLayoutInputValues[field]
        if (nextDrafts[field] !== nextValue) {
          nextDrafts[field] = nextValue
          changed = true
        }
      })

      return changed ? nextDrafts : previousDrafts
    })
  }, [projectorLayoutInputValues])

  const languages = useMemo(() => {
    const source = Array.isArray(sessionMeta?.languages)
      ? sessionMeta.languages
      : []
    if (source.length > 0) return source
    return [
      {
        id: 'primary',
        name: '第一語言',
        code: 'lang-1',
        isPrimary: true,
      },
    ]
  }, [sessionMeta])

  const cells = useMemo(
    () => (Array.isArray(sessionMeta?.cells) ? sessionMeta.cells : []),
    [sessionMeta],
  )
  const selectedCellId = sessionMeta?.selectedCellId || cells[0]?.id || ''
  const selectedCell =
    cells.find((cell) => cell.id === selectedCellId) || null
  const legacyViewerCell = cells.find(cell => cell.id === sessionMeta?.legacyViewerCellId)
  const primaryLanguage = languages[0] || {
    id: 'primary',
    name: '第一語言',
    code: 'lang-1',
    isPrimary: true,
  }
  const extraLanguages = languages.filter((language) => language.id !== 'primary')
  const comparisonLanguage =
    extraLanguages.find((language) => language.id === comparisonLanguageId) || null
  const visibleLanguages =
    comparisonLanguageId === ALL_LANGUAGES_OPTION_ID
      ? languages
      : comparisonLanguage
        ? [primaryLanguage, comparisonLanguage]
        : [primaryLanguage]
  const primaryLanguageName = primaryLanguage?.name || '第一語言'
  const selectedScriptParseModel =
    SCRIPT_PARSE_MODEL_OPTIONS.find((model) => model.id === scriptParseModel) ||
    SCRIPT_PARSE_MODEL_OPTIONS[0]
  const viewerDefaultLanguageId =
    sessionMeta?.viewerDefaultLanguageId || languages[0]?.id || 'primary'
  const projectorDefaultLanguageId =
    sessionMeta?.projectorDefaultLanguageId || languages[0]?.id || 'primary'
  const projectorSecondaryLanguageId = languages.some(language =>
    language.id === sessionMeta?.projectorSecondaryLanguageId && language.id !== projectorDefaultLanguageId)
    ? sessionMeta.projectorSecondaryLanguageId
    : languages.find(language => language.id !== projectorDefaultLanguageId)?.id || null
  const selectedProjectorLanguageMode = normalizeProjectorLanguageMode(
    sessionMeta?.projectorLanguageMode || projectorLanguageMode,
  )
  const musicEffectEnabled = sessionMeta?.musicEffectEnabled !== false
  const subtitleControlMode =
    sessionMeta?.subtitleControlMode === SUBTITLE_CONTROL_MODES.AUTO
      ? SUBTITLE_CONTROL_MODES.AUTO
      : SUBTITLE_CONTROL_MODES.MANUAL
  const subtitleControlModeLabel =
    subtitleControlMode === SUBTITLE_CONTROL_MODES.AUTO ? '自動模式' : '手動模式'
  const autoFollowStatusLabelMap = {
    idle: '待命',
    listening: '定位中',
    searching: '重新定位',
    advanced: '已先推',
    verified: '已核對',
    corrected: '已校正',
  }
  const autoFollowStatusLabel =
    autoFollowStatusLabelMap[autoFollow.status] || autoFollow.status || '待命'
  const autoFollowConfidenceLabel =
    typeof autoFollow.confidence === 'number'
      ? ` 比對 ${(autoFollow.confidence * 100).toFixed(0)}%`
      : ''
  const autoFollowTriggerThreshold = safeFiniteNumber(
    autoFollow.triggerThreshold,
    DEFAULT_AUTO_FOLLOW_STATE.triggerThreshold,
  )
  const transcriptionBusy =
    transcription.active || transcription.status === 'connecting'
  const audioDiagnosticsVisible =
    subtitleControlMode === SUBTITLE_CONTROL_MODES.AUTO || transcriptionBusy
  const micLevel = safeFiniteNumber(micDiagnostics.lastLevel)
  const backendLevel = safeFiniteNumber(autoFollow.lastAudioLevel)
  const backendAckLevel = safeFiniteNumber(micDiagnostics.lastAckLevel)
  const micLevelLabel = micLevel.toFixed(3)
  const backendLevelLabel = backendLevel.toFixed(3)
  const backendAckLevelLabel = backendAckLevel.toFixed(3)
  const now = Date.now()
  const micHasRecentAudio =
    micDiagnostics.active && micDiagnostics.lastSentAt &&
    now - micDiagnostics.lastSentAt < 2500
  const micHasRecentSignal =
    micHasRecentAudio && micDiagnostics.lastHeardAt &&
    now - micDiagnostics.lastHeardAt < 2500
  const backendHasRecentAudio =
    transcriptionBusy && autoFollow.lastAudioAt && now - autoFollow.lastAudioAt < 3000
  let audioBriefLabel = '未收音'
  if (micHasRecentAudio) {
    if (micLevel >= autoFollowTriggerThreshold) audioBriefLabel = `有聲音 ${micLevelLabel}`
    else if (micHasRecentSignal) audioBriefLabel = `低音量 ${micLevelLabel}`
    else audioBriefLabel = `本機收音 ${micLevelLabel}`
  } else if (backendHasRecentAudio) {
    audioBriefLabel = `後端收到音訊 ${backendLevelLabel}`
  } else if (transcriptionBusy || micDiagnostics.active) {
    audioBriefLabel = '等待音訊讀值'
  }
  const existingRoleOptions = useMemo(() => {
    const roles = new Set()
    if (Array.isArray(sessionMeta?.roles)) {
      sessionMeta.roles.forEach((role) => {
        const normalizedRole = normalizeRoleInput(role)
        if (normalizedRole) roles.add(normalizedRole)
      })
    }
    lines.forEach((line) => {
      if (!line || typeof line !== 'object' || line.type === 'direction') return
      const role = normalizeRoleInput(line.role)
      if (role) {
        roles.add(role)
      }
    })
    return Array.from(roles).sort((left, right) => left.localeCompare(right, 'zh-Hant'))
  }, [lines, sessionMeta?.roles])

  const setDraftInputValue = (cellId, languageId, value) => {
    if (!cellId || !languageId) return
    setDraftInputs((prev) => ({
      ...prev,
      [cellId]: {
        ...(prev[cellId] || {}),
        [languageId]: value,
      },
    }))
  }

  const getDraftInputValue = (cellId, languageId) => {
    if (!cellId || !languageId) return ''
    return draftInputs[cellId]?.[languageId] || ''
  }

  const syncLanguageSourceDrafts = useCallback(
    (cellId, languageSources, { forceLanguageId = '' } = {}) => {
      if (!cellId || !languageSources || typeof languageSources !== 'object') return

      setDraftInputs((prev) => {
        const currentCellDrafts = prev[cellId] || {}
        const previousServerDrafts = serverDraftInputsRef.current[cellId] || {}
        const nextCellDrafts = { ...currentCellDrafts }
        const nextServerDrafts = { ...previousServerDrafts }

        Object.entries(languageSources).forEach(([languageId, entry]) => {
          if (!languageId || languageId === 'primary') return
          const nextText = typeof entry?.text === 'string' ? entry.text : ''
          const localText = currentCellDrafts[languageId]
          const previousServerText = previousServerDrafts[languageId]

          if (
            forceLanguageId === languageId ||
            typeof localText !== 'string' ||
            localText === previousServerText
          ) {
            nextCellDrafts[languageId] = nextText
          }

          nextServerDrafts[languageId] = nextText
        })

        serverDraftInputsRef.current = {
          ...serverDraftInputsRef.current,
          [cellId]: nextServerDrafts,
        }

        return {
          ...prev,
          [cellId]: nextCellDrafts,
        }
      })
    },
    [],
  )

  const primaryScriptInput = getDraftInputValue(selectedCellId, 'primary')

  const viewerAliasBaseUrl = useMemo(() => {
    if (typeof window === 'undefined') return '/v/'
    return `${window.location.origin}/v/`
  }, [])

  const viewerUrl = useMemo(() => {
    if (typeof window === 'undefined' || !selectedCell?.viewerToken) return ''
    return `${window.location.origin}/viewer/${selectedCell.viewerToken}`
  }, [selectedCell?.viewerToken])

  const viewerShareUrl = viewerUrl

  const prompterUrl = viewerUrl ? `${viewerUrl}?mode=prompter` : ''

  const projectorUrl = useMemo(() => {
    if (typeof window === 'undefined' || !sessionMeta?.projectorToken) return ''
    return `${window.location.origin}/projector/${sessionMeta.projectorToken}`
  }, [sessionMeta?.projectorToken])

  useEffect(() => {
    setViewerAliasInput(sessionMeta?.viewerAlias || '')
  }, [sessionMeta?.viewerAlias])

  useEffect(() => {
    setProgramTitleInput(sessionMeta?.title || '')
  }, [sessionMeta?.title])

  useEffect(() => clearProjectorRepeat, [clearProjectorRepeat])

  useEffect(() => {
    let cancelled = false

    const generateQrCode = async () => {
      if (!viewerShareUrl) {
        setQrCodeUrl('')
        return
      }

      try {
        const nextQrCodeUrl = await QRCode.toDataURL(viewerShareUrl, {
          errorCorrectionLevel: 'M',
          margin: 1,
          width: 512,
        })
        if (!cancelled) {
          setQrCodeUrl(nextQrCodeUrl)
        }
      } catch {
        if (!cancelled) {
          setQrCodeUrl('')
        }
      }
    }

    generateQrCode()
    return () => {
      cancelled = true
    }
  }, [viewerShareUrl])

  const applyProjectorSettingsPayload = useCallback((projectorPayload) => {
    if (!projectorPayload || typeof projectorPayload !== 'object') return
    const nextLayout = normalizeProjectorLayout(projectorPayload?.layout)
    const nextDisplayMode = normalizeProjectorDisplayMode(projectorPayload?.displayMode)
    const nextLanguageMode = normalizeProjectorLanguageMode(
      projectorPayload?.languageMode,
    )
    const nextRevision = normalizeProjectorRevision(projectorPayload?.revision)

    if (nextRevision < projectorRevisionRef.current) {
      return
    }

    const layoutMatchesDraft = areProjectorLayoutsEqual(
      nextLayout,
      projectorLayoutDraftRef.current,
    )
    const displayModeMatchesDraft =
      nextDisplayMode === projectorDisplayModeDraftRef.current

    if (
      (projectorLayoutDirtyRef.current && !layoutMatchesDraft) ||
      (projectorDisplayModeDirtyRef.current && !displayModeMatchesDraft)
    ) {
      return
    }

    projectorRevisionRef.current = nextRevision
    projectorLayoutDirtyRef.current = false
    projectorDisplayModeDirtyRef.current = false
    projectorLayoutDraftRef.current = nextLayout
    projectorDisplayModeDraftRef.current = nextDisplayMode
    setProjectorLayout(nextLayout)
    setProjectorDisplayMode(nextDisplayMode)
    setProjectorLanguageMode(nextLanguageMode)
  }, [])

  const applyTranscriptionPayload = useCallback((rawTranscription) => {
    const captureId = captureStateRef.current.captureId
    if (captureId && rawTranscription?.captureId && rawTranscription.captureId !== captureId) return
    if (rawTranscription?.autoCaptureStopMessage && captureId && rawTranscription.captureId === captureId && captureRecovery.desired) {
      captureRecovery.stop({preserveText: false})
      autoStartedTranscriptionRef.current = false
      setMicDiagnostics(prev => ({...prev, active: false}))
      setStatus({kind: 'info', message: rawTranscription.autoCaptureStopMessage})
    }
    const nextTranscription = normalizeTranscriptionState(rawTranscription)
    if (nextTranscription.status === 'error') {
      if (captureId && rawTranscription?.captureId === captureId && rawTranscription?.recoverable)
        captureRecovery.request(rawTranscription.recoveryReason || 'provider_backpressure')
    }
    setTranscription(() => {
      if (transcriptionContextDirtyRef.current) {
        return {
          ...nextTranscription,
          transcriptionContext: transcriptionContextDraftRef.current,
        }
      }

      transcriptionContextDraftRef.current =
        nextTranscription.transcriptionContext
      return nextTranscription
    })
  }, [captureRecovery])

  const applySessionPayload = useCallback(
    (payload) => {
      const nextSession =
        payload && typeof payload.session === 'object' ? payload.session : null
      const nextLines = Array.isArray(payload?.lines)
        ? payload.lines.map((line) => {
            const cueId = getMusicCueId(line)
            if (
              cueId &&
              Object.prototype.hasOwnProperty.call(
                musicCueTextDraftsRef.current,
                cueId,
              )
            ) {
              return {
                ...line,
                musicText: musicCueTextDraftsRef.current[cueId],
              }
            }
            return line
          })
        : []
      const nextLiveIndex = clampLineIndex(
        Number.isInteger(payload?.currentIndex) ? payload.currentIndex : 0,
        nextLines.length,
      )
      const nextSelectedCellId =
        nextSession?.selectedCellId ||
        (Array.isArray(nextSession?.cells) ? nextSession.cells[0]?.id : '') ||
        ''
      positionCellIdRef.current = nextSelectedCellId
      linesRef.current = nextLines
      setSessionMeta(nextSession)
      if (Array.isArray(payload?.recognitionLanguageHints)) {
        setRecognitionLanguageHints(payload.recognitionLanguageHints)
      }
      if (payload?.output) setOutput(payload.output)
      setLines(nextLines)
      syncLanguageSourceDrafts(nextSelectedCellId, payload?.languageSources)
      const nextLiveLineId = nextLines[nextLiveIndex]?.id || null
      const liveLineChanged =
        Boolean(nextLiveLineId) &&
        liveLineIdRef.current !== nextLiveLineId
      if (
        liveLineChanged &&
        !editingModeEnabledRef.current
      ) {
        requestCueScroll(nextLiveLineId)
      }
      liveLineIdRef.current = nextLiveLineId
      liveCurrentIndexRef.current = nextLiveIndex
      setLiveCurrentIndex(nextLiveIndex)
      setCurrentIndex((prev) =>
        editingModeEnabledRef.current ? clampLineIndex(prev, nextLines.length) : nextLiveIndex,
      )
      setDisplayEnabled(
        typeof payload?.displayEnabled === 'boolean'
          ? payload.displayEnabled
          : true,
      )
      setRoleColorEnabled(payload?.roleColorEnabled !== false)
      setStageDirectionsAsDialogue(payload?.stageDirectionsAsDialogue === true)
      setScriptEndStop({enabled: payload?.stopAtScriptEnd === true, phrase: payload?.scriptEndPhrase || ''})
      setKeepBackgroundFollow(payload?.keepBackgroundFollow === true)
      setSilenceTimeout(payload?.silenceTimeout || {enabled: false, minutes: 5})
      applyProjectorSettingsPayload(payload?.projector)
      applyTranscriptionPayload(payload?.transcription)
      setAutoFollow(normalizeAutoFollowState(payload?.autoFollow))
      setHistoryState({
        canUndo: payload?.history?.canUndo === true,
        canRedo: payload?.history?.canRedo === true,
      })
    },
    [
      applyProjectorSettingsPayload,
      applyTranscriptionPayload,
      requestCueScroll,
      syncLanguageSourceDrafts,
    ],
  )

  const clearTranscriptionContextSaveTimer = useCallback(() => {
    if (!transcriptionContextSaveTimerRef.current) return
    window.clearTimeout(transcriptionContextSaveTimerRef.current)
    transcriptionContextSaveTimerRef.current = null
  }, [])

  const persistTranscriptionContext = useCallback(() => {
    clearTranscriptionContextSaveTimer()
    if (!transcriptionContextDirtyRef.current || !sessionId) {
      return Promise.resolve(true)
    }

    const socket = socketRef.current
    if (!socket?.connected) {
      return Promise.resolve(false)
    }

    const revision = transcriptionContextRevisionRef.current
    const context = transcriptionContextDraftRef.current
    return new Promise((resolve) => {
      socket.timeout(5000).emit(
        'transcription:set-context',
        { sessionId, transcriptionContext: context },
        (error, response) => {
          if (error || response?.ok !== true) {
            if (transcriptionContextRevisionRef.current === revision) {
              setStatus({
                kind: 'error',
                message: '無法保存辨識主題／術語提示，請再試一次',
              })
            }
            resolve(false)
            return
          }

          if (
            transcriptionContextRevisionRef.current !== revision ||
            transcriptionContextDraftRef.current !== context
          ) {
            resolve(true)
            return
          }

          const savedContext =
            typeof response.transcriptionContext === 'string'
              ? response.transcriptionContext
              : context
          transcriptionContextDirtyRef.current = false
          transcriptionContextDraftRef.current = savedContext
          setTranscription((previousTranscription) => ({
            ...previousTranscription,
            transcriptionContext: savedContext,
          }))
          resolve(true)
        },
      )
    })
  }, [clearTranscriptionContextSaveTimer, sessionId])

  const scheduleTranscriptionContextSave = useCallback(() => {
    clearTranscriptionContextSaveTimer()
    transcriptionContextSaveTimerRef.current = window.setTimeout(() => {
      transcriptionContextSaveTimerRef.current = null
      void persistTranscriptionContext()
    }, TRANSCRIPTION_CONTEXT_SAVE_DELAY_MS)
  }, [clearTranscriptionContextSaveTimer, persistTranscriptionContext])

  const handleTranscriptionContextChange = useCallback(
    (event) => {
      const nextContext = event.target.value
      transcriptionContextDraftRef.current = nextContext
      transcriptionContextDirtyRef.current = true
      transcriptionContextRevisionRef.current += 1
      setTranscription((previousTranscription) => ({
        ...previousTranscription,
        transcriptionContext: nextContext,
      }))
      scheduleTranscriptionContextSave()
    },
    [scheduleTranscriptionContextSave],
  )

  const releaseMicrophoneCapture = useCallback(() => { captureRecovery.stop() }, [captureRecovery])

  const clearPendingLineClick = useCallback(() => {
    if (!pendingLineClickTimeoutRef.current) return
    window.clearTimeout(pendingLineClickTimeoutRef.current)
    pendingLineClickTimeoutRef.current = null
  }, [])

  const sendCue = useCallback(index => {
    const socket = socketRef.current
    const line = linesRef.current[index]
    if (!controlReady.current || !socket?.connected || !line || !sessionId) return
    const request = {index, lineId: line.id, cellId: positionCellIdRef.current, connectionId: socket.id, sessionId}
    pendingCueRequestRef.current = request
    setPendingIndex(index)
    // The highlighted cue always comes from the server. Multiple rapid presses
    // can still advance relative to the latest unconfirmed request.
    socket.timeout(CUE_CONFIRM_TIMEOUT_MS).emit('setCurrentIndex', request, (error, result) => {
      if (pendingCueRequestRef.current !== request) return
      invalidateCue()
      if (!socket.connected || socket.id !== request.connectionId) return
      if (error || !result?.ok) {
        controlReady.current = false
        setControlLink('syncing')
        socket.emit('join', {sessionId, role: 'control', controlPositionPatches: true})
      }
    })
  }, [sessionId, invalidateCue])

  const queueLineSelection = useCallback(index => {
    clearPendingLineClick()
    if (!editingModeEnabledRef.current && !controlReady.current) return
    const target = linesRef.current[index]?.id
    const cell = positionCellIdRef.current
    pendingLineClickTimeoutRef.current = window.setTimeout(() => {
      pendingLineClickTimeoutRef.current = null
      if (cell !== positionCellIdRef.current || target !== linesRef.current[index]?.id) return
      setEditingCell(null)
      if (editingModeEnabledRef.current) {
        setCurrentIndex(index)
        lineInsertionAnchorIdRef.current = target
      } else sendCue(index)
    }, 180)
  }, [clearPendingLineClick, sendCue])

  useEffect(() => {
    if (typeof window === 'undefined') return
    window.localStorage.setItem(
      storageKeys.rememberKey,
      rememberKey ? 'true' : 'false',
    )

    if (rememberKey && apiKey) {
      window.localStorage.setItem(storageKeys.apiKey, apiKey)
    }

    if (!rememberKey) {
      window.localStorage.removeItem(storageKeys.apiKey)
    }
  }, [rememberKey, apiKey])

  useEffect(() => {
    if (typeof window === 'undefined') return
    window.localStorage.setItem(storageKeys.scriptParseModel, scriptParseModel)
  }, [scriptParseModel])

  useEffect(() => {
    let cancelled = false

    const loadAuth = async () => {
      try {
        const response = await fetch('/api/auth/me')
        const data = await response.json().catch(() => ({}))
        if (cancelled) return
        if (!data?.user) {
          navigate('/', { replace: true })
          return
        }
        setUser(data.user)
      } catch {
        if (!cancelled) {
          navigate('/', { replace: true })
        }
      } finally {
        if (!cancelled) {
          setAuthReady(true)
        }
      }
    }

    loadAuth()
    return () => {
      cancelled = true
    }
  }, [navigate])

  useEffect(() => {
    if (!extraLanguages.length) {
      setComparisonLanguageId(PRIMARY_ONLY_OPTION_ID)
      return
    }

    if (!comparisonLanguageId) {
      setComparisonLanguageId(extraLanguages[0].id)
      return
    }

    if (
      comparisonLanguageId === PRIMARY_ONLY_OPTION_ID ||
      comparisonLanguageId === ALL_LANGUAGES_OPTION_ID
    ) {
      return
    }

    if (!extraLanguages.some((language) => language.id === comparisonLanguageId)) {
      setComparisonLanguageId(extraLanguages[0].id)
    }
  }, [comparisonLanguageId, extraLanguages])

  useEffect(() => {
    if (!extraLanguages.length) {
      setSimpleImportLanguageId('')
      return
    }
    if (!extraLanguages.some((language) => language.id === simpleImportLanguageId)) {
      setSimpleImportLanguageId(extraLanguages[0].id)
    }
  }, [extraLanguages, simpleImportLanguageId])

  useEffect(() => {
    if (editingCell && editingCell.index >= lines.length) {
      setEditingCell(null)
    }
  }, [lines, editingCell])

  useEffect(() => {
    setCurrentIndex((prev) => clampLineIndex(prev, lines.length))
    const nextLiveIndex = clampLineIndex(liveCurrentIndexRef.current, lines.length)
    liveCurrentIndexRef.current = nextLiveIndex
    setLiveCurrentIndex(nextLiveIndex)
  }, [lines.length])

  useEffect(() => {
    if (!editingCell) return
    if (!languages.some((language) => language.id === editingCell.languageId)) {
      setEditingCell(null)
    }
  }, [editingCell, languages])

  useEffect(() => {
    if (!roleEditor) return
    if (roleEditor.index < 0 || roleEditor.index >= lines.length) {
      setRoleEditor(null)
      return
    }
    const targetLine = lines[roleEditor.index]
    if (!targetLine || targetLine.type === 'direction') {
      setRoleEditor(null)
    }
  }, [lines, roleEditor])

  useEffect(() => {
    if (editingModeEnabled) return
    setCurrentIndex(liveCurrentIndex)
  }, [editingModeEnabled, liveCurrentIndex])

  useEffect(() => {
    if (
      musicRangeAnchorLineId &&
      !lines.some((line) => line?.id === musicRangeAnchorLineId)
    ) {
      setMusicRangeAnchorLineId(null)
    }
  }, [lines, musicRangeAnchorLineId])

  useEffect(() => {
    setMusicRangeAnchorLineId(null)
  }, [sessionId, selectedCellId])

  useEffect(() => {
    liveLineIdRef.current = null
    lineInsertionAnchorIdRef.current = null
    setCueScrollRequest(null)
  }, [sessionId])

  useEffect(() => {
    clearTranscriptionContextSaveTimer()
    transcriptionContextDraftRef.current = ''
    transcriptionContextDirtyRef.current = false
    transcriptionContextRevisionRef.current += 1
  }, [clearTranscriptionContextSaveTimer, sessionId])

  const cueRange = useCueWindow(lines, editingModeEnabled, cueScrollRequest, scriptListRef, rowRefs)

  useLayoutEffect(() => {
    if (!cueScrollRequest || cueScrollRequest.editing !== editingModeEnabledRef.current) return
    const targetIndex = linesRef.current.findIndex(
      (line) => line?.id === cueScrollRequest.lineId,
    )
    if (targetIndex < 0) return
    const node = rowRefs.current[targetIndex]
    const list = scriptListRef.current
    if (!node || !list?.clientHeight) return

    const cue = node.getBoundingClientRect()
    const listTop = list.getBoundingClientRect().top + list.clientTop
    const previousCue = rowRefs.current[targetIndex - 1]?.getBoundingClientRect()
    // Keep at most one cue of context above the active cue and give the rest to upcoming lines.
    const lead = Math.max(0, Math.min(list.clientHeight / 3,
      previousCue ? cue.top - previousCue.top : 0, list.clientHeight - cue.height))
    list.scrollTop += cue.top - listTop - lead
  }, [cueScrollRequest])

  useEffect(() => {
    if (!authReady || !user || !sessionId) return

    let disposed = false
    const socket = io()
    socketRef.current = socket

    const joinSession = () => {
      if (disposed || !sessionId) return
      socket.emit('join', { sessionId, role: 'control', controlPositionPatches: true })
    }

    const rejoinAndRefresh = () => {
      controlReady.current = false
      setControlLink('syncing')
      joinSession()
      void captureHealthRef.current?.flush()
      if (transcriptionContextDirtyRef.current) {
        void persistTranscriptionContext()
      }
    }

    const handleTranscriptionUpdate = (payload) => {
      applyTranscriptionPayload(payload?.transcription)
      setAutoFollow(normalizeAutoFollowState(payload?.autoFollow))
    }

    const handleAutoFollowUpdate = (payload) => {
      setAutoFollow(normalizeAutoFollowState(payload?.autoFollow))
    }

    const handlePositionUpdate = (payload) => {
      const position = resolveControlPosition(payload, {sessionId, cellId: positionCellIdRef.current,
        lines: linesRef.current})
      if (!position) {
        if (controlReady.current && socket.connected) {
          controlReady.current = false
          setControlLink('syncing')
          joinSession()
        }
        return
      }
      const {index, lineId} = position
      if (lineId && lineId !== liveLineIdRef.current && !editingModeEnabledRef.current) requestCueScroll(lineId)
      liveLineIdRef.current = lineId || null
      liveCurrentIndexRef.current = index
      setLiveCurrentIndex(index)
      if (!editingModeEnabledRef.current) setCurrentIndex(index)
      setDisplayEnabled(payload.displayEnabled !== false)
      setAutoFollow(normalizeAutoFollowState(payload.autoFollow))
    }

    const handleTranscriptionError = (payload) => {
      const message =
        payload && typeof payload.message === 'string'
          ? payload.message
          : '即時語音辨識發生錯誤'
      setStatus({ kind: 'error', message })
    }

    const markSocketConnected = () => {
      captureRecovery.setControlSocketId(socket.id)
      setMicDiagnostics((prev) => ({
        ...prev,
        socketConnected: true,
      }))
    }

    const markSocketDisconnected = () => {
      controlReady.current = false
      clearPendingLineClick()
      invalidateCue()
      setServerLoad(null)
      setControlLink('offline')
      // Audio has its own connection and continues through control reconnects.
      setMicDiagnostics((prev) => ({
        ...prev,
        socketConnected: false,
      }))
    }

    const handleCaptureHealth = (payload) => {
      if (payload?.recoverable && payload.captureId === captureStateRef.current.captureId)
        captureRecovery.request(payload.reason || 'capture_stalled')
    }

    const handleSessionDeleted = () => {
      releaseMicrophoneCapture()
      navigate('/', { replace: true })
    }

    const handleAlignmentProgress = (payload) => {
      if (!alignmentRequestRef.current || payload?.requestId !== alignmentRequestRef.current) return
      const scene = payload.phase?.startsWith('scene-')
      const phase = scene ? payload.phase.slice(6) : payload.phase
      const labels = { allocating: '全文分配', validating: '文字與格子檢查', auditing: '全文覆核', repairing: '修正對照結果' }
      if (!labels[phase]) return
      const label = scene ? { allocating: '逐場分配', validating: '逐場文字與格子檢查',
        auditing: '逐場覆核', repairing: '逐場修正對照結果' }[phase] : labels[phase]
      setAlignmentPhase(label)
      setStatus({ kind: 'info', message: `${label}進行中…` })
    }

    const offline = () => {
      markSocketDisconnected()
      socket.disconnect()
    }
    const online = () => { if (!disposed) socket.connect() }
    window.addEventListener('offline', offline)
    window.addEventListener('online', online)
    socket.on('connect', rejoinAndRefresh)
    socket.on('connect', markSocketConnected)
    socket.on('connect_error', markSocketDisconnected)
    let loadTimer
    socket.on('control:load', sample => {
      clearTimeout(loadTimer)
      setServerLoad(sample)
      loadTimer = setTimeout(() => setServerLoad(null), 7500)
    })
    socket.on('control:save', ({status}) => setSaveState(status))
    socket.on('control:backups', setShowBackups)
    socket.on('control:audience', ({cellId, count}) => {
      if (positionCellIdRef.current === cellId) setAudienceCount(count)
    })
    socket.on('disconnect', markSocketDisconnected)
    socket.on('control:capture-health', handleCaptureHealth)
    socket.on('control:update', payload => {
      if (disposed || !socket.connected || payload?.sessionId !== sessionId) return
      if (positionCellIdRef.current !== payload.session?.selectedCellId) invalidateCue()
      setAudienceCount(payload.audienceCount ?? 0)
      setSaveState(payload.saveState || 'loading')
      setShowBackups(payload.showBackups || [])
      applySessionPayload(payload)
      controlReady.current = true
      setControlLink('ready')
    })
    socket.on('control:position', handlePositionUpdate)
    socket.on('control:output', setOutput)
    socket.on('control:transcription', handleTranscriptionUpdate)
    socket.on('control:auto-follow', handleAutoFollowUpdate)
    socket.on('control:deleted', handleSessionDeleted)
    socket.on('alignment:progress', handleAlignmentProgress)
    socket.on('transcription:error', handleTranscriptionError)

    if (socket.connected) {
      markSocketConnected()
      rejoinAndRefresh()
    } else {
      setControlLink('syncing')
    }

    return () => {
      captureRecovery.cancel()
      clearTimeout(loadTimer)
      window.removeEventListener('offline', offline)
      window.removeEventListener('online', online)
      disposed = true
      releaseMicrophoneCapture()
      if (sessionId) {
        socket.emit('transcription:stop', { sessionId })
      }
      controlReady.current = false
      invalidateCue()
      clearPendingLineClick()
      socket.removeAllListeners()
      socket.disconnect()
      socketRef.current = null
    }
  }, [
    authReady,
    invalidateCue,
    clearPendingLineClick,
    user,
    navigate,
    sessionId,
    applySessionPayload,
    applyTranscriptionPayload,
    persistTranscriptionContext,
    requestCueScroll,
    captureRecovery,
    releaseMicrophoneCapture,
  ])

  useEffect(() => {
    return () => {
      clearPendingLineClick()
      clearTranscriptionContextSaveTimer()
      releaseMicrophoneCapture()
    }
  }, [clearPendingLineClick, clearTranscriptionContextSaveTimer, releaseMicrophoneCapture])

  useEffect(() => {
    if (activityEnded) {
      releaseMicrophoneCapture()
      setMicDiagnostics(prev => ({...prev, active: false}))
      autoStartedTranscriptionRef.current = false
      projectorStartedTranscriptionRef.current = false
      return
    }
    if (captureRecovery.desired || captureStateRef.current.starting) return
    if (transcription.active || transcription.status === 'connecting') {
      return
    }

    const state = captureStateRef.current
    if (state?.mediaStream || state?.audioContext || state?.captureNode) {
      releaseMicrophoneCapture()
    }
  }, [activityEnded, captureRecovery, releaseMicrophoneCapture, transcription.active, transcription.status])

  useEffect(() => {
    if (!transcription.error) {
      lastTranscriptionErrorRef.current = ''
      return
    }

    if (lastTranscriptionErrorRef.current === transcription.error) {
      return
    }

    lastTranscriptionErrorRef.current = transcription.error
    setStatus({
      kind: 'error',
      message: `即時語音辨識：${transcription.error}`,
    })
  }, [transcription.error])

  const requestSessionRefresh = async () => {
    if (!sessionId) return
    const response = await fetch(`/api/session/${sessionId}`)
    if (!response.ok) {
      throw new Error('無法重新載入節目')
    }
    const data = await response.json()
    applySessionPayload(data)
    return data
  }

  const performSessionMutation = async (
    request,
    { successMessage = '', keepStatus = false } = {},
  ) => {
    try {
      const response = await request()
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(formatMutationErrorMessage(data, '操作失敗'))
      }
      if (data && typeof data === 'object' && data.session) {
        applySessionPayload(data)
      } else if (sessionId) {
        await requestSessionRefresh()
      }
      if (!keepStatus) {
        setStatus({
          kind: 'success',
          message: successMessage || '已完成操作',
        })
      }
      return data
    } catch (error) {
      setStatus({
        kind: 'error',
        message: error.message || '操作失敗',
      })
      throw error
    }
  }

  const handleToggleDisplay = useCallback(() => {
    const socket = socketRef.current
    if (activityEnded || !controlReady.current || !socket?.connected || !sessionId) return
    socket.emit('setDisplay', {sessionId, displayEnabled: !displayEnabled, cellId: positionCellIdRef.current, connectionId: socket.id})
    if (!displayEnabled && !editingModeEnabled) requestCueScroll(linesRef.current[liveCurrentIndexRef.current]?.id)
  }, [activityEnded, sessionId, displayEnabled, editingModeEnabled, requestCueScroll])

  const handleToggleRoleColorEnabled = () => {
    if (!socketRef.current || !sessionId) return
    const nextState = !roleColorEnabled
    socketRef.current.emit('setRoleColorEnabled', {
      sessionId,
      roleColorEnabled: nextState,
    })
    setRoleColorEnabled(nextState)
    setStatus({
      kind: 'info',
      message: nextState
        ? '外部字幕已改為顏色區分角色'
        : '外部字幕已改為單色顯示',
    })
  }

  const handleSetSubtitleControlMode = async (mode) => {
    if (!socketRef.current || !sessionId) return
    const nextMode =
      mode === SUBTITLE_CONTROL_MODES.AUTO
        ? SUBTITLE_CONTROL_MODES.AUTO
        : SUBTITLE_CONTROL_MODES.MANUAL
    if (nextMode === subtitleControlMode &&
      (nextMode !== SUBTITLE_CONTROL_MODES.AUTO || transcriptionBusy)) return

    if (nextMode === SUBTITLE_CONTROL_MODES.AUTO) {
      if (!transcription.backgroundFollow || !transcriptionBusy) {
        const started = await handleStartLiveTranscription({ autoFollow: true })
        if (!started) return
      }
    } else if (!keepBackgroundFollow && (autoStartedTranscriptionRef.current || (captureRecovery.desired && captureRecovery.options?.autoFollow))) {
      handleStopLiveTranscription({ autoFollow: true })
    }

    socketRef.current.emit('setSubtitleControlMode', {
      sessionId,
      mode: nextMode,
    })
    setSessionMeta((prev) =>
      prev
        ? {
            ...prev,
            subtitleControlMode: nextMode,
          }
        : prev,
    )
    setStatus({
      kind: 'info',
      message:
        nextMode === SUBTITLE_CONTROL_MODES.AUTO
          ? '已切換為自動模式；投影仍使用固定劇本字幕'
          : keepBackgroundFollow && transcriptionBusy ? '已切回手動，背景辨識持續運作' : '已切換為手動模式',
    })
  }

  const handleToggleMusicEffectEnabled = () => {
    if (!socketRef.current || !sessionId) return
    const nextState = !musicEffectEnabled
    socketRef.current.emit('setMusicEffectEnabled', {
      sessionId,
      musicEffectEnabled: nextState,
    })
    setSessionMeta((prev) =>
      prev
        ? {
            ...prev,
            musicEffectEnabled: nextState,
          }
        : prev,
    )
    setStatus({
      kind: 'info',
      message: nextState
        ? '已開啟「此段有音樂」效果'
        : '已關閉「此段有音樂」效果',
    })
  }

  const handleViewerDefaultLanguageChange = (event) => {
    if (!socketRef.current || !sessionId) return
    const nextLanguageId = event.target.value
    socketRef.current.emit('setViewerDefaultLanguage', {
      sessionId,
      languageId: nextLanguageId,
    })
    setSessionMeta((prev) =>
      prev
        ? {
            ...prev,
            viewerDefaultLanguageId: nextLanguageId,
          }
        : prev,
    )
    setStatus({
      kind: 'info',
      message: '檢視端預設語言已更新',
    })
  }

  const handleProjectorLanguagesChange = (languageId, secondaryLanguageId) => {
    if (!socketRef.current?.connected || !sessionId || projectorLanguagesSaving) return
    setProjectorLanguagesSaving(true)
    socketRef.current.timeout(5000).emit('setProjectorLanguages', {
      sessionId, languageId, secondaryLanguageId,
    }, (error, response) => {
      setProjectorLanguagesSaving(false)
      if (error || response?.ok !== true) {
        setStatus({ kind: 'error', message: response?.reason || '未收到語言設定確認，請確認連線後重試' })
        return
      }
      setSessionMeta(prev => prev ? {
        ...prev, projectorDefaultLanguageId: languageId, projectorSecondaryLanguageId: secondaryLanguageId,
      } : prev)
      setStatus({ kind: 'info', message: '投影端語言已更新' })
    })
  }

  const handleProjectorLanguageModeChange = (event) => {
    if (!socketRef.current || !sessionId) return
    const nextLanguageMode = normalizeProjectorLanguageMode(event.target.value)
    socketRef.current.emit('setProjectorLanguageMode', {
      sessionId,
      languageMode: nextLanguageMode,
    })
    setProjectorLanguageMode(nextLanguageMode)
    setSessionMeta((prev) =>
      prev
        ? {
            ...prev,
            projectorLanguageMode: nextLanguageMode,
          }
        : prev,
    )
    setStatus({
      kind: 'info',
      message: '投影端語言顯示模式已更新',
    })
  }

  const handleUndo = async () => {
    if (!sessionId || !historyState.canUndo) return
    if (!await pendingLineSaveRef.current) return
    await performSessionMutation(
      () =>
        fetch(`/api/session/${sessionId}/undo`, {
          method: 'POST',
        }),
      { successMessage: '已復原上一個操作' },
    )
  }

  const handleRedo = async () => {
    if (!sessionId || !historyState.canRedo) return
    if (!await pendingLineSaveRef.current) return
    await performSessionMutation(
      () =>
        fetch(`/api/session/${sessionId}/redo`, {
          method: 'POST',
        }),
      { successMessage: '已重做操作' },
    )
  }

  const handleShiftCurrentIndex = useCallback(delta => {
    if (sessionMeta?.captionMode === 'live' || !controlReady.current) return
    clearPendingLineClick()
    setEditingCell(null)
    const current = pendingCueRequestRef.current?.index ?? liveCurrentIndexRef.current
    const nextIndex = clampLineIndex(current + delta, linesRef.current.length)
    if (nextIndex !== current) sendCue(nextIndex)
  }, [sessionMeta?.captionMode, clearPendingLineClick, sendCue])

  useEffect(() => {
    if (!sessionId) return

    const runHistoryAction = async (action) => {
      if (!await pendingLineSaveRef.current) return
      try {
        const response = await fetch(`/api/session/${sessionId}/${action}`, {
          method: 'POST',
        })
        const data = await response.json().catch(() => ({}))
        if (!response.ok) {
          throw new Error(data.error || '操作失敗')
        }
        if (data?.session) {
          applySessionPayload(data)
        }
      } catch (error) {
        setStatus({
          kind: 'error',
          message: error.message || '操作失敗',
        })
      }
    }

    const handleKeyDown = (event) => {
      if (event.isComposing || event.keyCode === 229) return
      const key = event.key.toLowerCase()
      const activeElement = document.activeElement
      const editingField =
        activeElement &&
        (activeElement.isContentEditable ||
          activeElement.closest('dialog[open]') ||
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeElement.tagName))

      if (!editingField && (event.metaKey || event.ctrlKey) && key === 'm') {
        event.preventDefault()
        handleToggleDisplay()
        return
      }

      if (!editingField && (event.metaKey || event.ctrlKey) && key === 'z') {
        event.preventDefault()
        if (event.shiftKey) {
          if (historyState.canRedo) {
            runHistoryAction('redo')
          }
        } else {
          if (historyState.canUndo) {
            runHistoryAction('undo')
          }
        }
        return
      }

      if (!editingField && (event.metaKey || event.ctrlKey) && key === 'y') {
        event.preventDefault()
        if (historyState.canRedo) {
          runHistoryAction('redo')
        }
        return
      }

      if (editingField) return
      if (!socketRef.current) return

      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault()
        handleShiftCurrentIndex(event.key === 'ArrowUp' ? -1 : 1)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    sessionId,
    activityEnded,
    displayEnabled,
    editingModeEnabled,
    historyState.canUndo,
    historyState.canRedo,
    applySessionPayload,
    handleShiftCurrentIndex,
    handleToggleDisplay,
  ])

  const handleStartLiveTranscription = async (options = {}) => {
    if (activityEnded) {
      setStatus({kind: 'info', message: '請先到設定 → 活動管理重新開放活動'})
      return false
    }
    const autoFollow = options.autoFollow === true
    const selectedSourceLanguage = options.languageOverride || transcription.language || 'zh-TW'
    if (!socketRef.current || !sessionId) {
      setStatus({kind: 'error', message: '尚未連上節目，無法啟動語音辨識'})
      return false
    }
    if (transcription.provider === 'openai' && !apiKey) {
      setStatus({kind: 'error', message: '請先填入 OpenAI API Key'})
      return false
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus({kind: 'error', message: '目前瀏覽器不支援麥克風錄音功能'})
      return false
    }
    if (!options.forceRestart && captureRecovery.desired) return true
    void persistTranscriptionContext()
    captureRecovery.onEvent = data => {
      if (data.type === 'level') {
        setMicDiagnostics(prev => ({...prev, active: true, lastLevel: data.level,
          lastSentAt: data.at, lastHeardAt: data.level > 0.003 ? data.at : prev.lastHeardAt}))
      } else if (data.type === 'automatic-capture-stop') {
        autoStartedTranscriptionRef.current = false
        setMicDiagnostics(prev => ({...prev, active: false}))
        setTranscription(prev => ({...prev, active: false, status: 'idle', backgroundFollow: false, error: ''}))
        setStatus({kind: 'info', message: data.message})
      } else if (data.type === 'receipt') {
        setMicDiagnostics(prev => ({...prev, lastAckAt: Date.now(), lastAckLevel: data.level,
          lastRejectReason: data.ok ? '' : data.reason || ''}))
      } else if (data.type === 'state') {
        const failed = ['fatal', 'source-error'].includes(data.status)
        setTranscription(prev => ({...prev, active: !failed, status: failed ? 'error' : data.status === 'running' ? 'running' : 'connecting',
          error: failed ? data.message : '', language: selectedSourceLanguage}))
        setStatus({kind: failed ? 'error' : 'info', message: data.message})
        if (failed) setMicDiagnostics(prev => ({...prev, active: captureRecovery.desired}))
      } else if (data.type === 'report' && ['capture_transport_delayed', 'capture_transport_congested'].includes(data.reason)) {
        setStatus({kind: 'info', message: '音訊傳輸延遲較高，本機持續收音，字幕可能稍晚。'})
      } else if (data.type === 'source-stalled') {
        setStatus({kind: 'info', message: '本機暫未收到新音訊，正在嘗試恢復音訊處理；請確認音訊裝置仍連接。'})
      }
    }
    try {
      setStatus({kind: 'info', message: '正在啟動本機收音…'})
      const started = await captureRecovery.start({
        origin: window.location.origin,
        clientInfo: {build: APP_BUILD, userAgent: navigator.userAgent, controlSocketId: socketRef.current.id, captureOwnerId},
        request: {sessionId, apiKey, autoFollow,
          provider: transcription.provider || DEFAULT_TRANSCRIPTION_PROVIDER,
          model: transcription.model || DEFAULT_TRANSCRIPTION_MODEL, language: selectedSourceLanguage,
          preserveTextOnRestart: options.preserveTextOnRestart === true,
          semanticSegmentationEnabled: true, dualChannelEnabled: transcription.provider === 'openai',
          transcriptionContext: transcription.transcriptionContext || '',
          speakerRecognitionEnabled: transcription.speakerRecognitionEnabled === true},
      })
      if (!started) return false
      setMicDiagnostics(prev => ({...prev, active: true}))
      autoStartedTranscriptionRef.current = autoFollow
      projectorStartedTranscriptionRef.current = !autoFollow
      if (!autoFollow) {
        projectorDisplayModeDirtyRef.current = true
        projectorDisplayModeDraftRef.current = PROJECTOR_DISPLAY_MODES.TRANSCRIPTION
        setProjectorDisplayMode(PROJECTOR_DISPLAY_MODES.TRANSCRIPTION)
        socketRef.current?.emit('setProjectorDisplayMode', {sessionId, displayMode: PROJECTOR_DISPLAY_MODES.TRANSCRIPTION})
      }
      return true
    } catch (error) {
      setTranscription(prev => ({...prev, active: false, status: 'error', error: error.message}))
      setMicDiagnostics(prev => ({...prev, active: false}))
      setStatus({kind: 'error', message: error.message || '無法啟動收音'})
      return false
    }
  }

  useEffect(() => {
    const timer = window.setInterval(() => {void captureHealthRef.current?.flush()}, 1000)
    return () => window.clearInterval(timer)
  }, [])

  const changeCaptionMode = async (mode, language) => {
    captureRecovery.cancel()
    if (!socketRef.current?.connected) throw new Error('尚未連上節目，請稍後再試')
    const response = await new Promise((resolve, reject) => socketRef.current.timeout(5000).emit('caption:set-mode', {
      sessionId, mode, language,
    }, (error, result) => error ? reject(new Error('字幕模式切換逾時，請確認連線')) : resolve(result)))
    if (!response?.ok) throw new Error(response?.reason || '無法切換字幕模式')
    setSessionMeta(response.session)
    return response.session
  }

  const handleEnterLiveCaptions = async () => {
    if (captionSwitching) return
    if (!await pendingLineSaveRef.current) return
    setCaptionSwitching(true)
    try {
      setEditingModeEnabled(false); setEditingCell(null)
      if (sessionMeta?.automaticLive) {
        await handleStartLiveTranscription({autoFollow: true, forceRestart: true, preserveTextOnRestart: true})
      } else if (sessionMeta?.captionMode !== 'live') {
        const state = await changeCaptionMode('live', liveLanguage || sessionMeta?.discussionLanguage || transcription.language || 'zh-TW')
        releaseMicrophoneCapture()
        await handleStartLiveTranscription({forceRestart: true, languageOverride: state.transcriptionLanguage})
      } else {
        await handleStartLiveTranscription({forceRestart: true, preserveTextOnRestart: true})
      }
    } catch (error) { setStatus({kind: 'error', message: error.message}) }
    finally { setCaptionSwitching(false) }
  }

  const handleReturnScriptCaptions = async () => {
    if (captionSwitching) return
    if (!await pendingLineSaveRef.current) return
    setCaptionSwitching(true)
    try {
      if (sessionMeta?.automaticLive) {
        const response = await new Promise((resolve, reject) => socketRef.current.timeout(5000).emit('performance:action', {
          sessionId, action: 'lock-script',
        }, (error, result) => error ? reject(new Error('切換逾時，請確認連線')) : resolve(result)))
        if (!response?.ok) throw new Error(response?.reason || '無法返回劇本')
        setStatus({kind: 'success', message: '已鎖定劇本輸出，收音與背景定位持續運作'})
        return
      }
      const state = await changeCaptionMode('script')
      releaseMicrophoneCapture()
      autoStartedTranscriptionRef.current = false; projectorStartedTranscriptionRef.current = false
      if (state.subtitleControlMode === SUBTITLE_CONTROL_MODES.AUTO) {
        const started = await handleStartLiveTranscription({autoFollow: true, forceRestart: true, languageOverride: state.transcriptionLanguage})
        if (!started) { setStatus({kind: 'error', message: '已返回劇本與保留的 CUE，但自動收音未啟動；請確認收音設定或切換手動跟戲。'}); return }
      }
      setStatus({kind: 'success', message: '已返回劇本字幕與保留的 CUE'})
    } catch (error) { setStatus({kind: 'error', message: error.message}) }
    finally { setCaptionSwitching(false) }
  }

  const handlePauseLiveCaptions = () => {
    captureRecovery.stop({preserveText: true})
    setMicDiagnostics(prev => ({...prev, active: false}))
    setStatus({kind: 'info', message: '已暫停收音，字幕保留；可繼續收音或返回劇本'})
  }

  const handleStopLiveTranscription = (options = {}) => {
    if (!sessionId) return
    if (transcription.backgroundFollow) {
      socketRef.current?.emit('transcription:stop-background', {sessionId})
      return
    }
    captureRecovery.stop({preserveText: false})
    setMicDiagnostics(prev => ({...prev, active: false}))
    if (options.autoFollow !== true) {
      projectorDisplayModeDirtyRef.current = true
      projectorDisplayModeDraftRef.current = PROJECTOR_DISPLAY_MODES.SCRIPT
      setProjectorDisplayMode(PROJECTOR_DISPLAY_MODES.SCRIPT)
      socketRef.current?.emit('setProjectorDisplayMode', {
        sessionId,
        displayMode: PROJECTOR_DISPLAY_MODES.SCRIPT,
      })
    }
    autoStartedTranscriptionRef.current = false
    projectorStartedTranscriptionRef.current = false
    setStatus({
      kind: 'info',
      message:
        options.autoFollow === true
          ? '已停止自動跟戲收音'
          : '已停止即時語音辨識',
    })
  }

  const handleTranscriptionLanguageChange = async (event) => {
    const language = event.target.value
    if (!language || language === transcription.language) return
    const languageName =
      transcription.sourceLanguages.find((entry) => entry.code === language)?.name ||
      language
    const shouldRestart = transcription.active || transcription.status === 'connecting'
    if (
      shouldRestart &&
      !window.confirm(
        `要將現場接收語言切換為「${languageName}」嗎？辨識連線會短暫重新建立。`,
      )
    ) {
      return
    }

    setTranscription((prev) => ({ ...prev, language }))
    if (!shouldRestart) {
      socketRef.current?.emit('transcription:set-language', {
        sessionId,
        language,
      })
      return
    }
    setStatus({ kind: 'info', message: `正在切換至 ${languageName}…` })
    await handleStartLiveTranscription({
      forceRestart: true,
      preserveTextOnRestart: true,
      languageOverride: language,
      autoFollow: autoFollow.listening === true,
    })
  }

  const handleFollowingScriptLanguageChange = event => {
    if (!socketRef.current?.connected || !sessionId) return
    const language = transcription.language || 'zh-TW'
    const languageId = event.target.value || null
    socketRef.current.timeout(5000).emit('transcription:set-script-language', {
      sessionId, language, languageId,
    }, (error, response) => {
      if (error || response?.ok !== true) {
        setStatus({kind: 'error', message: response?.reason || '未收到劇本欄設定確認，請重試'})
        return
      }
      setTranscription(previous => ({...previous, followingScript: response.followingScript}))
      setStatus({kind: 'info', message: response.followingScript?.message || '跟戲劇本欄已更新，已重設定位'})
    })
  }

  const handleViewerTranslationLanguageAccessChange = (
    languageCode,
    allowed,
  ) => {
    if (!sessionId || !socketRef.current) return
    setTranscription((prev) => {
      const nextAllowedCodes = new Set(prev.allowedTranslationLanguageCodes)
      if (allowed) {
        nextAllowedCodes.add(languageCode)
      } else {
        nextAllowedCodes.delete(languageCode)
      }
      return {
        ...prev,
        allowedTranslationLanguageCodes: prev.translationLanguages
          .map((language) => language?.code)
          .filter((code) => code && nextAllowedCodes.has(code)),
      }
    })
    socketRef.current.emit(
      'transcription:set-viewer-language-access',
      { sessionId, languageCode, allowed },
      (ack) => {
        if (ack?.ok === true) return
        setStatus({
          kind: 'error',
          message: '無法更新觀眾翻譯語言設定，請稍後再試',
        })
        socketRef.current?.emit('join', { sessionId, role: 'control', controlPositionPatches: true })
      },
    )
  }

  const handleJumpToLine = (index) => {
    clearPendingLineClick()
    setEditingCell(null)
    setRoleEditor(null)
    lineInsertionAnchorIdRef.current = lines[index]?.id || null
    if (editingModeEnabledRef.current) {
      setCurrentIndex(index)
      return
    }
    sendCue(index)
  }

  const handleEditingModeChange = (event) => {
    clearPendingLineClick()
    const nextEnabled = event.target.checked
    const index = liveCurrentIndexRef.current
    const lineId = linesRef.current[index]?.id
    editingModeEnabledRef.current = nextEnabled
    setEditingModeEnabled(nextEnabled)
    if (!nextEnabled) setEditingCell(null)
    if (nextEnabled) lineInsertionAnchorIdRef.current = lineId || null
    setCurrentIndex(index)
    requestCueScroll(lineId, nextEnabled)
  }

  const handleOpenRoleEditor = (event, index) => {
    event.stopPropagation()
    clearPendingLineClick()
    setEditingCell(null)
    const currentRole = normalizeRoleInput(lines[index]?.role)
    const shouldUseCustomOption =
      Boolean(currentRole) && !existingRoleOptions.includes(currentRole)
    setRoleEditor({
      index,
      selection: currentRole
        ? shouldUseCustomOption
          ? NEW_ROLE_OPTION_ID
          : currentRole
        : '',
      customRole: shouldUseCustomOption ? currentRole : '',
    })
  }

  const handleRoleEditorSelectionChange = (event) => {
    const nextSelection = event.target.value
    setRoleEditor((prev) =>
      prev
        ? {
            ...prev,
            selection: nextSelection,
          }
        : prev,
    )
  }

  const handleRoleEditorCustomRoleChange = (event) => {
    const nextRole = event.target.value
    setRoleEditor((prev) =>
      prev
        ? {
            ...prev,
            customRole: nextRole,
          }
        : prev,
    )
  }

  const handleCloseRoleEditor = (event) => {
    event?.stopPropagation?.()
    setRoleEditor(null)
  }

  const handleSaveLineRole = (event, index) => {
    event?.stopPropagation?.()
    if (!socketRef.current || !sessionId) return
    if (!roleEditor || roleEditor.index !== index) return

    const line = lines[index]
    if (!line || line.type === 'direction') {
      setRoleEditor(null)
      return
    }

    const nextRole =
      roleEditor.selection === NEW_ROLE_OPTION_ID
        ? normalizeRoleInput(roleEditor.customRole)
        : normalizeRoleInput(roleEditor.selection)
    if (roleEditor.selection === NEW_ROLE_OPTION_ID && !nextRole) {
      setStatus({ kind: 'error', message: '請輸入新角色名稱' })
      return
    }

    const currentRole = normalizeRoleInput(line.role)
    if (currentRole === nextRole) {
      setRoleEditor(null)
      return
    }

    setLines((prev) => applyLineRoleUpdate(prev, index, nextRole))
    socketRef.current.emit('setLineRole', {
      sessionId,
      index,
      role: nextRole,
    })
    setRoleEditor(null)
    setStatus({
      kind: 'success',
      message: nextRole ? `已設定角色：${nextRole}` : '已清除角色',
    })
  }

  const handleRoleEditorKeyDown = (event, index) => {
    event.stopPropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      setRoleEditor(null)
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      handleSaveLineRole(event, index)
    }
  }

  const shiftIndexesAfterLineInsertion = (insertAfterIndex) => {
    setCurrentIndex((prev) => (prev > insertAfterIndex ? prev + 1 : prev))
    setEditingCell((prev) => {
      if (!prev || prev.index <= insertAfterIndex) return prev
      return { ...prev, index: prev.index + 1 }
    })
  }

  const shiftIndexesAfterLineRemoval = (removedIndex) => {
    setCurrentIndex((prev) => {
      if (prev > removedIndex) return Math.max(prev - 1, 0)
      if (prev === removedIndex) return Math.max(removedIndex - 1, 0)
      return prev
    })
    setEditingCell((prev) => {
      if (!prev) return prev
      if (prev.index === removedIndex) return null
      if (prev.index > removedIndex) {
        return { ...prev, index: prev.index - 1 }
      }
      return prev
    })
  }

  const setLineDraft = (lineId, languageId, value) => {
    if (!lineId || !languageId) return
    const draftKey = getLineDraftKey(lineId, languageId)
    lineDraftsRef.current[draftKey] = value
  }

  const clearLineDraft = (lineId, languageId) => {
    if (!lineId || !languageId) return
    const draftKey = getLineDraftKey(lineId, languageId)
    composingLineDraftsRef.current.delete(draftKey)
    if (!Object.prototype.hasOwnProperty.call(lineDraftsRef.current, draftKey)) {
      return
    }
    delete lineDraftsRef.current[draftKey]
  }

  const clearLineDraftsForLine = (lineId) => {
    if (!lineId) return
    const prefix = `${lineId}:`
    Object.keys(lineDraftsRef.current).forEach((draftKey) => {
      if (draftKey.startsWith(prefix)) delete lineDraftsRef.current[draftKey]
    })
  }

  const handleLineTextClick = (event, index, languageId) => {
    event.stopPropagation()
    lineInsertionAnchorIdRef.current = lines[index]?.id || null
    if (
      editingCell &&
      (editingCell.lineId
        ? editingCell.lineId === lines[index]?.id
        : editingCell.index === index) &&
      editingCell.languageId === languageId
    ) {
      return
    }
    setRoleEditor(null)
    queueLineSelection(index)
  }

  const handleLineTextDoubleClick = (event, index, languageId) => {
    event.stopPropagation()
    clearPendingLineClick()
    setRoleEditor(null)
    const lineId = lines[index]?.id
    if (!lineId) return
    if (!editingModeEnabledRef.current) {
      editingModeEnabledRef.current = true
      setEditingModeEnabled(true)
      requestCueScroll(lineId, true)
    }
    setCurrentIndex(index)
    lineInsertionAnchorIdRef.current = lineId
    setEditingCell({
      index,
      lineId,
      languageId,
      baseText: getLineLanguageText(lines[index], languageId),
    })
  }

  const handleLineInput = (event, lineId, languageId) => {
    setLineDraft(lineId, languageId, event.currentTarget.value ?? '')
  }

  const handleLineCompositionStart = (lineId, languageId) => {
    composingLineDraftsRef.current.add(getLineDraftKey(lineId, languageId))
  }

  const handleLineCompositionEnd = (event, lineId, languageId) => {
    const draftKey = getLineDraftKey(lineId, languageId)
    setLineDraft(lineId, languageId, event.currentTarget.value ?? '')
    composingLineDraftsRef.current.delete(draftKey)
  }

  const handleLineBlur = (event, index, lineId, languageId) => {
    const cellKey = getEditingCellKey(index, languageId)
    if (skipBlurRef.current.has(cellKey)) {
      skipBlurRef.current.delete(cellKey)
      return
    }
    if (
      !editingCell ||
      (editingCell.lineId
        ? editingCell.lineId !== lineId
        : editingCell.index !== index) ||
      editingCell.languageId !== languageId
    ) {
      return
    }
    const editingLineId = editingCell.lineId || lineId
    const latestLines = linesRef.current
    const currentIndex = latestLines.findIndex(
      (line) => line?.id === editingLineId,
    )
    if (editingCell.lineId && currentIndex < 0) {
      setEditingCell(null)
      setStatus({
        kind: 'error',
        message: '這句字幕已被其他操作刪除或重建；輸入草稿已保留',
      })
      return
    }
    const resolvedIndex = currentIndex >= 0 ? currentIndex : index
    setEditingCell(null)
    const draftKey = getLineDraftKey(editingLineId, languageId)
    composingLineDraftsRef.current.delete(draftKey)
    const draftText = Object.prototype.hasOwnProperty.call(
      lineDraftsRef.current,
      draftKey,
    )
      ? lineDraftsRef.current[draftKey]
      : event.currentTarget.value ?? ''
    const newText = normalizeEditableSegment(draftText)
    const currentLine = latestLines[resolvedIndex]
    const currentText = getLineLanguageText(currentLine, languageId)
    if (newText === currentText) {
      clearLineDraft(editingLineId, languageId)
      return
    }
    if (!socketRef.current?.connected || !sessionId) {
      setEditingCell({
        index: resolvedIndex,
        lineId: editingLineId,
        languageId,
        baseText: currentText,
      })
      setStatus({
        kind: 'error',
        message: '目前未連線，字幕草稿已保留但尚未保存',
      })
      return
    }
    const shouldRemoveLine = shouldRemoveLineAfterLanguageUpdate(
      currentLine,
      languageId,
      newText,
    )

    let resolveSave
    pendingLineSaveRef.current = new Promise((resolve) => { resolveSave = resolve })
    socketRef.current.timeout(5000).emit(
      'updateLine',
      {
        sessionId,
        index: resolvedIndex,
        lineId: editingLineId,
        text: newText,
        languageId,
        expectedText: editingCell.baseText,
      },
      (ackError, result) => {
        resolveSave(!ackError && result?.ok === true)
        if (ackError) {
          setEditingCell({
            index: resolvedIndex,
            lineId: editingLineId,
            languageId,
            baseText: editingCell.baseText,
          })
          setStatus({
            kind: 'error',
            message: '伺服器未確認保存；字幕草稿已保留',
          })
          return
        }
        if (result?.ok) {
          clearLineDraft(editingLineId, languageId)
          setStatus({ kind: 'success', message: '字幕內容已更新' })
          return
        }

        setEditingCell({
          index: resolvedIndex,
          lineId: editingLineId,
          languageId,
          baseText:
            ['edit_conflict', 'save_failed'].includes(result?.reason) &&
            typeof result.currentText === 'string'
              ? result.currentText
              : editingCell.baseText,
        })
        setStatus({
          kind: 'error',
          message:
            result?.reason === 'line_not_found'
              ? '這句字幕已被其他操作刪除；輸入草稿已保留'
              : result?.reason === 'edit_conflict'
                ? '這句字幕已被其他控制端修改；你的草稿仍保留，請確認後再保存'
                : result?.reason === 'save_failed' ? '字幕已套用但尚未寫入，正在重試，草稿仍保留' : '字幕尚未保存，請確認連線後再試',
        })
      },
    )
    setLines((prev) => {
      const next = applyLineLanguageTextUpdate(
        prev,
        resolvedIndex,
        languageId,
        newText,
      )
      if (!shouldRemoveLine || resolvedIndex < 0 || resolvedIndex >= next.length) {
        return next
      }
      return next.filter((_, lineIndex) => lineIndex !== resolvedIndex)
    })
    if (shouldRemoveLine) {
      shiftIndexesAfterLineRemoval(resolvedIndex)
    }
    setStatus({ kind: 'info', message: '正在保存字幕…' })
  }

  const handleToggleLineType = (event, index) => {
    event.stopPropagation()
    const currentLine = lines[index]
    if (!socketRef.current || !sessionId || !currentLine) return
    const nextType =
      currentLine.type === 'direction' ? 'dialogue' : 'direction'

    setLines((prev) => {
      const next = [...prev]
      next[index] = { ...currentLine, type: nextType }
      return next
    })

    socketRef.current.emit('updateLine', {
      sessionId,
      index,
      text: currentLine.text,
      type: nextType,
      languageId: 'primary',
    })
  }

  const handleToggleLineMusic = (event, index) => {
    event.stopPropagation()
    if (!socketRef.current || !sessionId) return
    const checked = event.target.checked
    const lineId = lines[index]?.id
    const shiftPressed = event.shiftKey || event.nativeEvent?.shiftKey
    const anchorIndex = musicRangeAnchorLineId
      ? lines.findIndex((line) => line?.id === musicRangeAnchorLineId)
      : -1

    if (shiftPressed && anchorIndex >= 0 && anchorIndex !== index) {
      const rangeStart = Math.min(anchorIndex, index)
      const rangeEnd = Math.max(anchorIndex, index)
      const anchorLine = lines[anchorIndex]
      const musicCueId = checked
        ? getMusicCueId(anchorLine) || createMusicCueId()
        : ''
      const musicText = checked ? getMusicText(anchorLine) : ''
      setLines((prev) =>
        applyMusicRangeState(prev, rangeStart, rangeEnd, checked, {
          musicCueId,
          musicText,
        }),
      )
      socketRef.current.emit('setLineMusicRange', {
        sessionId,
        startIndex: rangeStart,
        endIndex: rangeEnd,
        startLineId: lines[rangeStart]?.id,
        endLineId: lines[rangeEnd]?.id,
        music: checked,
        musicCueId,
        musicText,
      })
      setStatus({
        kind: 'info',
        message: `已${checked ? '設定' : '清除'}音樂範圍：第 ${rangeStart + 1} 行到第 ${rangeEnd + 1} 行`,
      })
      return
    }

    const musicCueId = checked ? createMusicCueId() : ''
    const musicText = checked ? DEFAULT_MUSIC_TEXT : ''
    setLines((prev) =>
      applyLineMusicState(prev, index, checked, { musicCueId, musicText }),
    )
    setMusicRangeAnchorLineId(lineId || null)
    socketRef.current.emit('setLineMusic', {
      sessionId,
      index,
      lineId,
      music: checked,
      musicCueId,
      musicText,
    })
    setStatus({
      kind: 'info',
      message: `第 ${index + 1} 行已${checked ? '標記' : '取消'}音樂；按住 Shift 點擊其他行可設定整段`,
    })
  }

  const handleMusicCueTextChange = (event, musicCueId) => {
    event.stopPropagation()
    if (!musicCueId) return
    const nextText = event.target.value.slice(0, MAX_MUSIC_TEXT_CHARS)
    musicCueTextDraftsRef.current[musicCueId] = nextText
    setLines((previousLines) =>
      previousLines.map((line) =>
        getMusicCueId(line) === musicCueId
          ? { ...line, musicText: nextText }
          : line,
      ),
    )
  }

  const persistMusicCueText = (musicCueId) => {
    if (!socketRef.current || !sessionId || !musicCueId) return
    const currentText = Object.prototype.hasOwnProperty.call(
      musicCueTextDraftsRef.current,
      musicCueId,
    )
      ? musicCueTextDraftsRef.current[musicCueId]
      : getMusicText(lines.find((line) => getMusicCueId(line) === musicCueId))

    socketRef.current.timeout(5000).emit(
      'setMusicCueText',
      { sessionId, musicCueId, musicText: currentText },
      (error, response) => {
        if (error || response?.ok !== true) {
          setStatus({
            kind: 'error',
            message: '音樂提示文字尚未保存，輸入內容已保留',
          })
          return
        }

        const savedText = response.musicText || DEFAULT_MUSIC_TEXT
        if (musicCueTextDraftsRef.current[musicCueId] === currentText) {
          delete musicCueTextDraftsRef.current[musicCueId]
        }
        const hasNewerDraft = Object.prototype.hasOwnProperty.call(
          musicCueTextDraftsRef.current,
          musicCueId,
        )
        setLines((previousLines) =>
          previousLines.map((line) =>
            getMusicCueId(line) === musicCueId
              ? {
                  ...line,
                  musicText: hasNewerDraft
                    ? musicCueTextDraftsRef.current[musicCueId]
                    : savedText,
                }
              : line,
          ),
        )
        setStatus({ kind: 'success', message: '音樂提示文字已保存' })
      },
    )
  }

  const handleLineKeyDown = (event, index, languageId) => {
    if (
      event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229 ||
      composingLineDraftsRef.current.has(getLineDraftKey(lines[index]?.id, languageId))
    ) return
    if (!socketRef.current || !sessionId) return

    const cellKey = getEditingCellKey(index, languageId)
    const node = event.currentTarget
    if (!node) return

    const selectionContext = getCollapsedLineSelectionContext(node)
    if (!selectionContext) return

    const { caretOffset, normalizedFull, beforeText, afterText } = selectionContext

    const currentLine = lines[index]
    const currentType =
      typeof currentLine === 'object' && currentLine?.type === 'direction'
        ? 'direction'
      : 'dialogue'
    const currentMusic = isLineMarkedMusic(currentLine)
    const currentLanguageText = getLineLanguageText(currentLine, languageId)

    if (
      event.key === 'Backspace' &&
      !event.shiftKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      caretOffset === 0 &&
      index > 0
    ) {
      event.preventDefault()
      clearLineDraftsForLine(currentLine?.id)
      const currentText = normalizedFull
      const mergePreview = applyLineLanguageMergeIntoPrevious(
        lines,
        index,
        languageId,
        currentText,
      )
      setLines(
        (prev) =>
          applyLineLanguageMergeIntoPrevious(
            prev,
            index,
            languageId,
            currentText,
          ).lines,
      )
      if (mergePreview.removedCurrentLine) {
        shiftIndexesAfterLineRemoval(index)
      }
      setEditingCell({ index: index - 1, lineId: lines[index - 1]?.id, languageId })
      socketRef.current.emit('mergeLineIntoPrevious', {
        sessionId,
        index,
        currentText,
        languageId,
      })
      setStatus({ kind: 'info', message: '字幕已併回上一段' })
      return
    }

    if (event.key !== 'Enter') return
    if (event.shiftKey || event.isComposing || event.keyCode === 229) return

    if (normalizedFull) {
      setLines((prev) =>
        applyLineLanguageTextUpdate(prev, index, languageId, normalizedFull),
      )
    }

    if (!beforeText) return
    event.preventDefault()

    if (!afterText) {
      clearLineDraft(currentLine?.id, languageId)
      if (beforeText !== currentLanguageText) {
        socketRef.current.emit('updateLine', {
          sessionId,
          index,
          text: beforeText,
          languageId,
        })
      }
      skipBlurRef.current.add(cellKey)

      if (node.value !== beforeText) {
        node.value = beforeText
      }

      setLines((prev) => {
        const next = [...prev]
        next[index] = updateLineLanguageText(next[index], languageId, beforeText)
        next.splice(
          index + 1,
          0,
          createBlankLineRecord(languages, {
            type: currentType,
            music: currentMusic,
            musicCueId: getMusicCueId(currentLine),
            musicText: getMusicText(currentLine),
            role: currentLine?.role || null,
            languageId,
            text: '',
          }),
        )
        return next
      })
      shiftIndexesAfterLineInsertion(index)
      setEditingCell({ index: index + 1, lineId: null, languageId })
      socketRef.current.emit('insertLineAfter', {
        sessionId,
        index,
        lineId: currentLine?.id,
        type: currentType,
        languageId,
      })
      return
    }

    skipBlurRef.current.add(cellKey)
    clearLineDraft(currentLine?.id, languageId)
    if (node.value !== beforeText) {
      node.value = beforeText
    }

    if (languageId !== 'primary') {
      const movePreview = applyLineLanguageSuffixMoveToNext(
        lines,
        index,
        languageId,
        beforeText,
        afterText,
        languages,
      )
      setLines(
        (prev) =>
          applyLineLanguageSuffixMoveToNext(
            prev,
            index,
            languageId,
            beforeText,
            afterText,
            languages,
          ).lines,
      )
      if (movePreview.insertedLine) {
        shiftIndexesAfterLineInsertion(index)
      }
      setEditingCell({ index: index + 1, lineId: movePreview.lines[index + 1]?.id, languageId })
      socketRef.current.emit('moveLanguageSuffixToNextLine', {
        sessionId,
        index,
        beforeText,
        afterText,
        languageId,
      })
      return
    }

    setLines((prev) => {
      const next = [...prev]
      next[index] = updateLineLanguageText(next[index], languageId, beforeText)
      next.splice(
        index + 1,
        0,
        createBlankLineRecord(languages, {
          type: currentType,
          music: currentMusic,
          musicCueId: getMusicCueId(currentLine),
          musicText: getMusicText(currentLine),
          role: currentLine?.role || null,
          languageId,
          text: afterText,
        }),
      )
      return next
    })
    shiftIndexesAfterLineInsertion(index)
    setEditingCell({ index: index + 1, lineId: null, languageId })
    socketRef.current.emit('splitLine', {
      sessionId,
      index,
      beforeText,
      afterText,
      languageId,
    })
  }

  const handleDeleteLine = (event, index) => {
    event.stopPropagation()
    if (!socketRef.current || !sessionId || !lines[index]) return

    clearLineDraftsForLine(lines[index]?.id)
    setLines((prev) => prev.filter((_, lineIndex) => lineIndex !== index))
    shiftIndexesAfterLineRemoval(index)
    setRoleEditor(null)
    socketRef.current.emit('deleteLine', { sessionId, index })
    setStatus({ kind: 'info', message: '字幕已刪除' })
  }

  const handleInsertLanguageLineAfter = (event, index, language) => {
    event.stopPropagation()
    clearPendingLineClick()
    const languageId = language?.id || 'primary'
    const currentLine = lines[index]
    if (!socketRef.current || !sessionId || !currentLine) return

    const currentType =
      typeof currentLine === 'object' && currentLine?.type === 'direction'
        ? 'direction'
        : 'dialogue'
    const draftLine = createBlankLineRecord(languages, {
      type: currentType,
      music: isLineMarkedMusic(currentLine),
      musicCueId: getMusicCueId(currentLine),
      musicText: getMusicText(currentLine),
      role: currentLine?.role || null,
      languageId,
      text: '',
    })

    setRoleEditor(null)
    setLines((prev) => {
      if (!Array.isArray(prev) || index < 0 || index >= prev.length) return prev
      const next = [...prev]
      next.splice(index + 1, 0, draftLine)
      return next
    })
    shiftIndexesAfterLineInsertion(index)
    setEditingCell({ index: index + 1, lineId: draftLine.id, languageId })
    socketRef.current.emit('insertLineAfter', {
      sessionId,
      index,
      lineId: currentLine.id,
      type: currentType,
      languageId,
    })
    setStatus({
      kind: 'success',
      message: `已新增 ${language?.name || '語言'} 字幕格`,
    })
  }

  const handleClearLineLanguage = (event, index, language) => {
    event.stopPropagation()
    clearPendingLineClick()
    const languageId = language?.id || 'primary'
    const currentLine = lines[index]
    if (!socketRef.current || !sessionId || !currentLine) return
    if (!getLineLanguageText(currentLine, languageId).trim()) return
    clearLineDraft(currentLine.id, languageId)

    if (languageId !== 'primary') {
      const shiftResult = applyLineLanguageClearAndShiftUp(lines, index, languageId)
      setLines(shiftResult.lines)
      if (shiftResult.removedLineIndex >= 0) {
        shiftIndexesAfterLineRemoval(shiftResult.removedLineIndex)
      } else {
        setEditingCell((prev) => {
          if (
            prev &&
            prev.index === index &&
            prev.languageId === languageId
          ) {
            return null
          }
          return prev
        })
      }
      setRoleEditor(null)
      socketRef.current.emit('clearLanguageAndShiftUp', {
        sessionId,
        index,
        languageId,
      })
      setStatus({
        kind: 'info',
        message: `已清除 ${language?.name || '語言'} 此行內容，後續字幕已上移`,
      })
      return
    }

    const shouldRemoveLine = shouldRemoveLineAfterLanguageUpdate(
      currentLine,
      languageId,
      '',
    )
    setLines((prev) => {
      const next = applyLineLanguageTextUpdate(prev, index, languageId, '')
      if (!shouldRemoveLine || index < 0 || index >= next.length) {
        return next
      }
      return next.filter((_, lineIndex) => lineIndex !== index)
    })
    if (shouldRemoveLine) {
      shiftIndexesAfterLineRemoval(index)
    } else {
      setEditingCell((prev) => {
        if (
          prev &&
          prev.index === index &&
          prev.languageId === languageId
        ) {
          return null
        }
        return prev
      })
    }
    setRoleEditor(null)
    socketRef.current.emit('updateLine', {
      sessionId,
      index,
      text: '',
      languageId,
    })
    setStatus({
      kind: 'info',
      message: `已清除 ${language?.name || '語言'} 此行內容`,
    })
  }

  const createDraftLine = (baseLine = null) => ({
    id: `draft-line-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    text: '',
    type:
      baseLine && typeof baseLine === 'object' && baseLine.type === 'direction'
        ? 'direction'
        : 'dialogue',
    music: isLineMarkedMusic(baseLine),
    musicCueId: getMusicCueId(baseLine) || null,
    musicText: getMusicText(baseLine),
    role:
      baseLine && typeof baseLine === 'object' && baseLine.role
        ? baseLine.role
        : null,
    translations: buildBlankTranslations(languages),
  })

  const handleAddLine = async () => {
    if (!sessionId || !selectedCellId) return

    const editingLineIndex = editingCell?.lineId
      ? lines.findIndex((line) => line?.id === editingCell.lineId)
      : Number.isInteger(editingCell?.index)
        ? editingCell.index
        : -1
    const rememberedAnchorIndex = editingModeEnabled
      ? lines.findIndex(
          (line) => line?.id === lineInsertionAnchorIdRef.current,
        )
      : -1
    const insertAfterIndex =
      editingLineIndex >= 0 && editingLineIndex < lines.length
        ? editingLineIndex
        : rememberedAnchorIndex >= 0
          ? rememberedAnchorIndex
          : lines.length > 0
            ? clampLineIndex(currentIndex, lines.length)
            : -1
    const insertionIndex = insertAfterIndex + 1
    const anchorLine = lines[insertAfterIndex] || null
    const draftLine = createDraftLine(anchorLine)
    setRoleEditor(null)

    if (lines.length === 0 || !socketRef.current?.connected) {
      const nextLines = [...lines]
      nextLines.splice(insertionIndex, 0, draftLine)
      try {
        await performSessionMutation(
          () =>
            fetch(`/api/session/${sessionId}/lines`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                cellId: selectedCellId,
                lines: nextLines,
              }),
            }),
          {
            successMessage:
              lines.length === 0 ? '已新增第一個字幕格' : '已在目前字幕下方新增字幕格',
          },
        )
        lineInsertionAnchorIdRef.current = draftLine.id
        setEditingCell({
          index: insertionIndex,
          lineId: draftLine.id,
          languageId: 'primary',
        })
      } catch {
        // performSessionMutation already reports the error.
      }
      return
    }

    setLines((prev) => {
      const next = [...prev]
      next.splice(insertionIndex, 0, draftLine)
      return next
    })
    shiftIndexesAfterLineInsertion(insertAfterIndex)
    lineInsertionAnchorIdRef.current = draftLine.id
    setEditingCell({
      index: insertionIndex,
      lineId: draftLine.id,
      languageId: 'primary',
    })
    socketRef.current.timeout(5000).emit(
      'insertLineAfter',
      {
        sessionId,
        index: insertAfterIndex,
        lineId: anchorLine?.id,
        type: draftLine.type,
        languageId: 'primary',
      },
      (ackError, result) => {
        if (ackError || result?.ok !== true) {
          const draftIndex = linesRef.current.findIndex(
            (line) => line?.id === draftLine.id,
          )
          if (draftIndex < 0) {
            setStatus({ kind: 'success', message: '已在目前字幕下方新增字幕格' })
            return
          }
          setLines((prev) =>
            prev.filter((line) => line?.id !== draftLine.id),
          )
          shiftIndexesAfterLineRemoval(draftIndex)
          lineInsertionAnchorIdRef.current = anchorLine?.id || null
          setStatus({
            kind: 'error',
            message: '伺服器未確認新增字幕格，已撤回暫時空白格',
          })
          return
        }

        const savedLineId =
          typeof result.lineId === 'string' && result.lineId
            ? result.lineId
            : draftLine.id
        lineInsertionAnchorIdRef.current = savedLineId
        setLines((prev) =>
          prev.map((line) =>
            line?.id === draftLine.id ? { ...line, id: savedLineId } : line,
          ),
        )
        setEditingCell((prev) =>
          prev?.lineId === draftLine.id
            ? { ...prev, lineId: savedLineId }
            : prev,
        )
        setStatus({ kind: 'success', message: '已在目前字幕下方新增字幕格' })
      },
    )
  }

  const handleImportJson = async (event) => {
    const file = event.target.files?.[0]
    if (!file || !sessionId || !selectedCellId) return

    try {
      const content = await file.text()
      const parsed = JSON.parse(content)
      if (!Array.isArray(parsed) || parsed.length === 0) {
        throw new Error('檔案內容無有效字幕')
      }

      await performSessionMutation(
        () =>
          fetch(`/api/session/${sessionId}/lines`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              cellId: selectedCellId,
              lines: parsed,
            }),
          }),
        { successMessage: '字幕 JSON 已載入' },
      )
    } catch (error) {
      setStatus({
        kind: 'error',
        message: error.message || '載入字幕檔失敗',
      })
    } finally {
      if (jsonInputRef.current) {
        jsonInputRef.current.value = ''
      }
    }
  }

  const handleExportJson = () => {
    if (!lines.length) {
      setStatus({ kind: 'info', message: '目前沒有字幕可以匯出' })
      return
    }

    const payload = JSON.stringify(lines, null, 2)
    const blob = new Blob([payload], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${selectedCell?.name || 'subtitles'}.json`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
    setStatus({ kind: 'success', message: '字幕 JSON 已匯出' })
  }

  const handleExportPrimarySimpleJson = () => {
    if (!lines.length) {
      setStatus({ kind: 'info', message: '目前沒有字幕可以匯出' })
      return
    }
    const payload = lines.map((line) => ({
      id: line.id,
      text: getLineLanguageText(line, 'primary'),
    }))
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${selectedCell?.name || 'subtitles'}-${primaryLanguageName}-simple.json`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
    setStatus({ kind: 'success', message: `已匯出 ${payload.length} 格原語言字幕` })
  }

  const handleImportSimpleLanguageJson = async (event) => {
    const file = event.target.files?.[0]
    if (!file || !sessionId || !selectedCellId || !simpleImportLanguageId) return
    try {
      const parsed = JSON.parse(await file.text())
      if (!Array.isArray(parsed) || parsed.length === 0) {
        throw new Error('匯入檔必須是非空的 JSON 陣列')
      }
      const data = await performSessionMutation(
        () =>
          fetch(
            `/api/session/${sessionId}/cells/${selectedCellId}/languages/${simpleImportLanguageId}/simple-import`,
            {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ entries: parsed }),
            },
          ),
        { keepStatus: true },
      )
      const summary = data?.importSummary || {}
      const targetLanguage = extraLanguages.find(
        (language) => language.id === simpleImportLanguageId,
      )
      setStatus({
        kind: 'success',
        message: `${targetLanguage?.name || '指定語言'}已更新 ${summary.updated || 0} 格；空白略過 ${summary.blank || 0}、重複 ${summary.duplicate || 0}、找不到 ID ${summary.notFound || 0}、無效 ${summary.invalid || 0}`,
      })
    } catch (error) {
      setStatus({ kind: 'error', message: error.message || '匯入翻譯失敗' })
    } finally {
      if (simpleLanguageInputRef.current) simpleLanguageInputRef.current.value = ''
    }
  }

  const handleClearCurrentCellSubtitles = async () => {
    if (!sessionId || !selectedCellId || clearingSubtitles) return
    if (!lines.length) {
      setStatus({ kind: 'info', message: '目前場次已經是空的' })
      return
    }

    const confirmed = window.confirm(
      '確定要清空目前場次的所有字幕嗎？這會刪除已解析字幕 / cues，但不會刪除節目或帳號。',
    )
    if (!confirmed) return

    try {
      setClearingSubtitles(true)
      await performSessionMutation(
        () =>
          fetch(`/api/session/${sessionId}/lines`, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cellId: selectedCellId }),
          }),
        { successMessage: '目前場次已清空' },
      )
      setEditingCell(null)
      setRoleEditor(null)
      setMusicRangeAnchorLineId(null)
    } finally {
      setClearingSubtitles(false)
    }
  }

  const handleExportSessionBackup = async () => {
    if (!sessionId) return

    try {
      const response = await fetch(`/api/session/${sessionId}/backup`)
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(data.error || '匯出節目備份失敗')
      }

      const payload = JSON.stringify(data, null, 2)
      const blob = new Blob([payload], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      const filenameBase = (sessionMeta?.title || 'workspace')
        .replace(/[<>:"/\\|?*]+/g, '-')
        .trim()
      link.href = url
      link.download = `${filenameBase}.session-backup.json`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      URL.revokeObjectURL(url)
      setStatus({ kind: 'success', message: '節目備份 JSON 已匯出' })
    } catch (error) {
      setStatus({
        kind: 'error',
        message: error.message || '匯出節目備份失敗',
      })
    }
  }

  const handleImportSessionBackup = async (event) => {
    const file = event.target.files?.[0]
    if (!file) return

    setImportingSessionBackup(true)

    try {
      const content = await file.text()
      const parsed = JSON.parse(content)
      const response = await fetch('/api/session/import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(parsed),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(data.error || '匯入節目備份失敗')
      }

      setStatus({
        kind: 'success',
        message: '節目備份已匯入',
      })
      const nextSessionId = data?.sessionId || data?.session?.id
      if (nextSessionId) {
        navigate(`/control/${encodeURIComponent(nextSessionId)}`)
      } else {
        await requestSessionRefresh()
      }
    } catch (error) {
      setStatus({
        kind: 'error',
        message: error.message || '匯入節目備份失敗',
      })
    } finally {
      setImportingSessionBackup(false)
      if (sessionBackupInputRef.current) {
        sessionBackupInputRef.current.value = ''
      }
    }
  }

  const handleParsePrimaryScript = async (event) => {
    event.preventDefault()
    if (!sessionId || !selectedCellId) return
    if (!apiKey) {
      setStatus({ kind: 'error', message: '請先填入 OpenAI API Key' })
      return
    }
    if (!primaryScriptInput.trim()) {
      setStatus({ kind: 'error', message: '請先貼上第一語言劇本文字' })
      return
    }

    try {
      setParsingPrimary(true)
      setStatus({ kind: 'info', message: '正在解析角色並審核字幕分段…' })
      const data = await performSessionMutation(
        () =>
          fetch(`/api/session/${sessionId}/script/parse`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              apiKey,
              cellId: selectedCellId,
              scriptText: primaryScriptInput,
              scriptParseModel,
            }),
          }),
        { successMessage: '第一語言字幕已更新', keepStatus: true },
      )
      const parsedLineCount = Number.isInteger(data?.parsedLineCount)
        ? data.parsedLineCount
        : Array.isArray(data?.lines)
          ? data.lines.filter(
              (line) =>
                typeof line?.text === 'string' && line.text.trim().length > 0,
            ).length
          : 0
      const refreshedData = await requestSessionRefresh()
      const loadedLineCount = Array.isArray(refreshedData?.lines)
        ? refreshedData.lines.length
        : 0
      if (parsedLineCount > 0 && loadedLineCount === 0) {
        throw new Error('解析完成，但字幕沒有成功寫入目前場次')
      }
      setStatus({
        kind: data?.warning ? 'info' : 'success',
        message:
          data?.warning ||
          (loadedLineCount > 0
            ? `第一語言字幕已更新（${loadedLineCount} 行）`
            : '第一語言字幕已更新'),
      })
      setActivePanel((panel) => panel === 'script' ? null : panel)
    } finally {
      setParsingPrimary(false)
    }
  }

  const handleParseLanguageScript = async (event, languageId) => {
    event.preventDefault()
    if (!sessionId || !selectedCellId || !languageId) return
    if (!apiKey) {
      setStatus({ kind: 'error', message: '請先填入 OpenAI API Key' })
      return
    }

    const scriptText = getDraftInputValue(selectedCellId, languageId)
    const languageName =
      languages.find((language) => language.id === languageId)?.name || '目標語言'
    if (!scriptText.trim()) {
      setStatus({ kind: 'error', message: '請先貼上目標語言文字' })
      return
    }
    if (!lines.some(line => line.type !== 'direction' && line.text?.trim())) {
      setStatus({ kind: 'error', message: '請先準備第一語言字幕格，再貼上完整譯文' })
      return
    }

    const alignmentRequestId = window.crypto?.randomUUID?.() ||
      `alignment-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    try {
      setParsingLanguageId(languageId)
      alignmentRequestRef.current = alignmentRequestId
      setAlignmentPhase('全文分配')
      setStatus({ kind: 'info', message: '正在依原文字幕格做全文分配與覆核…' })
      const data = await performSessionMutation(
        () =>
          fetch(
            `/api/session/${sessionId}/cells/${selectedCellId}/languages/${languageId}/parse`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                apiKey,
                scriptText,
                scriptParseModel,
                alignmentRequestId,
              }),
            },
          ),
        { successMessage: '譯文已依原文字幕格對齊', keepStatus: true },
      )
      const segmentCount = Number.isInteger(
        data?.languageSources?.[languageId]?.segmentCount,
      )
        ? data.languageSources[languageId].segmentCount
        : null
      const parsedLineCount = Number.isInteger(data?.parsedLineCount)
        ? data.parsedLineCount
        : segmentCount
      setStatus({
        kind: data?.warning ? 'info' : 'success',
        message:
          data?.warning ||
          (parsedLineCount && parsedLineCount > 0
            ? `${languageName} 全文對齊與覆核完成（${parsedLineCount} 格）`
            : `${languageName} 全文對齊與覆核完成`),
      })
      setComparisonLanguageId(value => value === ALL_LANGUAGES_OPTION_ID ? value : languageId)
      setActivePanel((panel) => panel === 'script' ? null : panel)
    } catch {
      // performSessionMutation reports the error; preserve the pasted draft and dialog.
    } finally {
      setParsingLanguageId('')
      if (alignmentRequestRef.current === alignmentRequestId) alignmentRequestRef.current = null
      setAlignmentPhase('')
    }
  }

  const handleConfirmAlignment = async (event, line, language) => {
    event.stopPropagation()
    const key = `${line.id}:${language.id}`
    try {
      setConfirmingAlignmentKey(key)
      await performSessionMutation(() => fetch(`/api/session/${sessionId}/lines/${encodeURIComponent(line.id)}/languages/${encodeURIComponent(language.id)}/alignment/confirm`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedText: getLineLanguageText(line, language.id), expectedPrimaryText: line.text }),
      }), { successMessage: `${language.name} 此格對齊已人工確認` })
    } catch {
      // Keep the marker when the text changed or confirmation could not be saved.
    } finally {
      setConfirmingAlignmentKey('')
    }
  }

  const handleCopyViewerLink = async () => {
    if (!viewerShareUrl) return
    try {
      await navigator.clipboard.writeText(viewerShareUrl)
      setStatus({
        kind: 'success',
        message: sessionMeta?.viewerAlias
          ? '檢視端入口網址已複製'
          : '檢視端連結已複製',
      })
    } catch {
      setStatus({
        kind: 'error',
        message: '無法複製，請手動複製連結',
      })
    }
  }

  const handleCopyPrompterLink = async () => {
    if (!prompterUrl) return
    try {
      await navigator.clipboard.writeText(prompterUrl)
      setStatus({ kind: 'success', message: '提詞模式連結已複製' })
    } catch {
      setStatus({
        kind: 'error',
        message: '無法複製，請手動複製提詞模式連結',
      })
    }
  }

  const handleSaveProgramTitle = async () => {
    if (!sessionId) return
    await performSessionMutation(
      () =>
        fetch(`/api/session/${sessionId}/title`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: programTitleInput }),
        }),
      { successMessage: '節目名稱已更新' },
    )
  }

  const handleSaveViewerAlias = async () => {
    if (!sessionId) return
    const data = await performSessionMutation(
      () =>
        fetch(`/api/session/${sessionId}/viewer-alias`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ viewerAlias: viewerAliasInput }),
        }),
      { keepStatus: true },
    )
    const nextAlias = data?.session?.viewerAlias || ''
    setStatus({
      kind: 'success',
      message: nextAlias
        ? `檢視端入口已更新為 ${viewerAliasBaseUrl}${nextAlias}`
        : '檢視端入口已清除，已改回固定亂碼網址',
    })
  }

  const handleAddRole = async () => {
    if (!sessionId) return
    const name = window.prompt('新增角色名稱', '')
    if (name == null) return
    await performSessionMutation(
      () =>
        fetch(`/api/session/${sessionId}/roles`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        }),
      { successMessage: '已新增角色' },
    )
  }

  const handleRoleColor = (role, color) => performSessionMutation(
    () => fetch(`/api/session/${sessionId}/role-color`, {
      method: 'PUT',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({role, color}),
    }),
    {successMessage: color ? `已更新「${role}」的字幕顏色` : `「${role}」已恢復自動配色`},
  )

  const handleRenameRole = async (roleName) => {
    if (!sessionId || !roleName) return
    const name = window.prompt('重新命名角色', roleName)
    if (name == null) return
    await performSessionMutation(
      () =>
        fetch(`/api/session/${sessionId}/roles/${encodeURIComponent(roleName)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        }),
      { successMessage: '角色名稱已更新' },
    )
  }

  const handleDeleteRole = async (roleName) => {
    if (!sessionId || !roleName) return
    const confirmed = window.confirm(
      `要刪除「${roleName}」嗎？相關字幕行會改成無角色。`,
    )
    if (!confirmed) return
    await performSessionMutation(
      () =>
        fetch(`/api/session/${sessionId}/roles/${encodeURIComponent(roleName)}`, {
          method: 'DELETE',
        }),
      { successMessage: '角色已刪除' },
    )
  }

  const handleClearViewerAlias = async () => {
    if (!sessionId) return
    const previousViewerAlias = sessionMeta?.viewerAlias || ''
    setViewerAliasInput('')
    try {
      const data = await performSessionMutation(
        () =>
          fetch(`/api/session/${sessionId}/viewer-alias`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ viewerAlias: '' }),
          }),
        { keepStatus: true },
      )
      setStatus({
        kind: 'success',
        message: data?.session?.viewerAlias
          ? `檢視端入口已更新為 ${viewerAliasBaseUrl}${data.session.viewerAlias}`
          : '檢視端入口已清除，已改回固定亂碼網址',
      })
    } catch {
      setViewerAliasInput(previousViewerAlias)
    }
  }

  const handleCopyProjectorLink = async () => {
    if (!projectorUrl) return
    try {
      await navigator.clipboard.writeText(projectorUrl)
      setStatus({ kind: 'success', message: '投影端連結已複製' })
    } catch {
      setStatus({
        kind: 'error',
        message: '無法複製，請手動複製投影連結',
      })
    }
  }

  const handleOpenProjectorWindow = () => {
    if (!projectorUrl) return
    const nextWindow = window.open(projectorUrl, 'subtitle-machine-projector')
    if (nextWindow) {
      nextWindow.focus()
      setStatus({
        kind: 'info',
        message: '投影頁已開啟，請拖到外接螢幕後點右上角隱藏熱區切換全螢幕',
      })
      return
    }
    setStatus({
      kind: 'error',
      message: '瀏覽器封鎖了新視窗，請允許彈出視窗後重試',
    })
  }

  const updateProjectorLayout = (patch, successMessage = '') => {
    if (!socketRef.current || !sessionId) return
    const nextLayout = normalizeProjectorLayout({
      ...projectorLayoutDraftRef.current,
      ...patch,
    })
    projectorLayoutDirtyRef.current = true
    projectorLayoutDraftRef.current = nextLayout
    setProjectorLayout(nextLayout)
    socketRef.current.emit('updateProjectorLayout', {
      sessionId,
      layout: patch,
    })
    if (successMessage) {
      setStatus({ kind: 'success', message: successMessage })
    }
  }

  const handleProjectorLayoutInputChange = (field, event) => {
    const rawValue = event.target.value
    setProjectorLayoutInputDrafts((previousDrafts) => ({
      ...previousDrafts,
      [field]: rawValue,
    }))

    const trimmedValue = rawValue.trim()
    if (
      trimmedValue === '' ||
      trimmedValue === '-' ||
      trimmedValue === '+' ||
      !PROJECTOR_LAYOUT_INPUT_PATTERN.test(trimmedValue)
    ) {
      return
    }

    const nextValue = Number(trimmedValue)
    if (!Number.isFinite(nextValue)) return
    updateProjectorLayout({ [field]: nextValue })
  }

  const handleProjectorLayoutInputFocus = (field) => {
    activeProjectorLayoutInputRef.current = field
  }

  const handleProjectorLayoutInputBlur = (field) => {
    activeProjectorLayoutInputRef.current = null
    const latestLayout = normalizeProjectorLayout(projectorLayoutDraftRef.current)
    setProjectorLayoutInputDrafts((previousDrafts) => ({
      ...previousDrafts,
      [field]: String(latestLayout[field]),
    }))
  }

  const handleProjectorLayoutInputKeyDown = (event) => {
    if (event.key === 'Enter') {
      event.currentTarget.blur()
    }
  }

  const adjustProjectorLayout = (field, delta) => {
    const currentValue = Number(projectorLayoutDraftRef.current?.[field])
    const nextValue = (Number.isFinite(currentValue) ? currentValue : 0) + delta
    if (PROJECTOR_LAYOUT_INPUT_FIELDS.includes(field)) {
      const nextLayout = normalizeProjectorLayout({
        ...projectorLayoutDraftRef.current,
        [field]: nextValue,
      })
      activeProjectorLayoutInputRef.current = null
      setProjectorLayoutInputDrafts((previousDrafts) => ({
        ...previousDrafts,
        [field]: String(nextLayout[field]),
      }))
    }
    updateProjectorLayout({ [field]: nextValue })
  }

  const startProjectorLayoutRepeat = (field, delta, event) => {
    if (event?.button != null && event.button !== 0) return
    event?.preventDefault?.()
    clearProjectorRepeat()
    adjustProjectorLayout(field, delta)
    projectorRepeatRef.current.startTimer = window.setTimeout(() => {
      projectorRepeatRef.current.startTimer = null
      projectorRepeatRef.current.repeatTimer = window.setInterval(() => {
        adjustProjectorLayout(field, delta)
      }, PROJECTOR_REPEAT_INTERVAL_MS)
    }, PROJECTOR_REPEAT_START_DELAY_MS)
  }

  const stopProjectorLayoutRepeatFromKey = (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      clearProjectorRepeat()
    }
  }

  const getProjectorRepeatHandlers = (field, delta) => ({
    onPointerDown: (event) => startProjectorLayoutRepeat(field, delta, event),
    onPointerUp: clearProjectorRepeat,
    onPointerLeave: clearProjectorRepeat,
    onPointerCancel: clearProjectorRepeat,
    onKeyDown: (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      if (event.repeat) return
      startProjectorLayoutRepeat(field, delta, event)
    },
    onKeyUp: stopProjectorLayoutRepeatFromKey,
    onBlur: clearProjectorRepeat,
  })

  const handleProjectorDisplayModeChange = async (event) => {
    const nextDisplayMode = normalizeProjectorDisplayMode(event.target.value)
    if (nextDisplayMode === PROJECTOR_DISPLAY_MODES.TRANSCRIPTION) {
      await handleEnterLiveCaptions()
    } else await handleReturnScriptCaptions()
  }

  const handleResetProjectorLayout = () => {
    updateProjectorLayout(
      {
        ...normalizeProjectorLayout(),
      },
      '投影版面已重設',
    )
  }

  const handleDownloadQrCode = async () => {
    if (!qrCodeUrl) return
    try {
      const link = document.createElement('a')
      link.href = qrCodeUrl
      link.download = `${sessionMeta?.title || 'viewer'}-${selectedCell?.name || '場次'}-qr.png`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      setStatus({ kind: 'success', message: 'QR code 已下載' })
    } catch {
      window.open(qrCodeUrl, '_blank', 'noopener,noreferrer')
      setStatus({
        kind: 'info',
        message: '無法直接下載，已改為開啟 QR code 圖片',
      })
    }
  }

  const getCellViewerUrl = (cell) => {
    if (typeof window === 'undefined' || !cell?.viewerToken) return ''
    return `${window.location.origin}/viewer/${cell.viewerToken}`
  }

  const handleCopyCellViewerLink = async (cell) => {
    const url = getCellViewerUrl(cell)
    if (!url) return
    try {
      await navigator.clipboard.writeText(url)
      setStatus({ kind: 'success', message: `${cell.name}觀眾連結已複製` })
    } catch {
      setStatus({ kind: 'error', message: '無法複製，請手動複製連結' })
    }
  }

  const handleDownloadCellQrCode = async (cell) => {
    const url = getCellViewerUrl(cell)
    if (!url) return
    try {
      const dataUrl = await QRCode.toDataURL(url, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 512,
      })
      const link = document.createElement('a')
      link.href = dataUrl
      link.download = `${sessionMeta?.title || 'viewer'}-${cell.name}-qr.png`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      setStatus({ kind: 'success', message: `${cell.name} QR code 已下載` })
    } catch {
      setStatus({ kind: 'error', message: '無法產生 QR code' })
    }
  }

  const handleCreateCell = async () => {
    if (!sessionId) return
    const name = window.prompt('場次名稱', `場次 ${cells.length + 1}`)
    if (name == null) return
    await performSessionMutation(
      () =>
        fetch(`/api/session/${sessionId}/cells`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        }),
      { successMessage: '已新增場次' },
    )
  }

  const handleRenameCell = async (cell) => {
    if (!sessionId || !cell) return
    const name = window.prompt('重新命名場次', cell.name || '')
    if (name == null) return
    await performSessionMutation(
      () =>
        fetch(`/api/session/${sessionId}/cells/${cell.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        }),
      { successMessage: '已更新場次名稱' },
    )
  }

  const handleSelectCell = async (cellId) => {
    if (!sessionId || !cellId || changingAccess) return
    setChangingAccess(true)
    try {
      await performSessionMutation(
        () => fetch(`/api/session/${sessionId}/cells/${encodeURIComponent(cellId)}/select`, {method: 'POST'}),
        {successMessage: '已切換控制場次'},
      )
    } catch {
      // performSessionMutation displays the server error.
    } finally {
      setChangingAccess(false)
    }
  }

  const changeCellAccess = async (cell) => {
    if (!sessionId || activityEnded || changingAccess) return
    const ending = !cell.endedAt
    const selected = selectedCellId === cell.id
    const notice = ending
      ? `確定結束「${cell.name}」嗎？這場的觀眾會看到結束畫面，原連結與 QR Code 將停用。其他場次、投影和收音不受影響。${
        selected && !sessionMeta.legacyViewerCellId ? '舊版節目入口會固定在這場，避免觀眾跟到下一場。' : ''}`
      : `重新開放「${cell.name}」嗎？原連結與 QR Code 將恢復有效。${selected
        ? '觀眾重新開啟連結後會跟隨目前字幕。' : '觀眾會先看到等待畫面，不會切換目前控制場次。'}`
    if (!window.confirm(notice)) return
    setChangingAccess(true)
    try {
      await performSessionMutation(
        () => fetch(`/api/session/${sessionId}/cells/${encodeURIComponent(cell.id)}/${ending ? 'end' : 'reopen'}`, {method: 'POST'}),
        {successMessage: ending ? `「${cell.name}」已結束，觀眾連結已停用` : `「${cell.name}」已重新開放，請重新開啟原連結`},
      )
    } catch {
      // performSessionMutation displays the server error.
    } finally {
      setChangingAccess(false)
    }
  }

  const handleDeleteCell = async (cell) => {
    if (!sessionId || !cell) return
    const confirmed = window.confirm(`要刪除「${cell.name}」嗎？`)
    if (!confirmed) return
    await performSessionMutation(
      () =>
        fetch(`/api/session/${sessionId}/cells/${cell.id}`, {
          method: 'DELETE',
        }),
      { successMessage: '場次已刪除' },
    )
  }

  const handleAddLanguage = async () => {
    if (!sessionId) return
    const name = window.prompt('新增語言名稱', '第二語言')
    if (name == null) return
    const data = await performSessionMutation(
      () =>
        fetch(`/api/session/${sessionId}/languages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        }),
      { successMessage: '已新增語言' },
    )
    const nextLanguages = Array.isArray(data?.session?.languages)
      ? data.session.languages
      : []
    const nextLanguage = nextLanguages[nextLanguages.length - 1]
    if (nextLanguage?.id && nextLanguage.id !== 'primary') {
      setComparisonLanguageId(nextLanguage.id)
    }
  }

  const handleRenameLanguage = async (language) => {
    if (!sessionId || !language?.id) return
    const name = window.prompt('重新命名語言', language.name || '')
    if (name == null) return
    await performSessionMutation(
      () =>
        fetch(`/api/session/${sessionId}/languages/${language.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        }),
      { successMessage: '已更新語言名稱' },
    )
  }

  const handleDeleteLanguage = async (language) => {
    if (!sessionId || !language || language.id === 'primary') return
    const confirmed = window.confirm(`要刪除「${language.name}」嗎？`)
    if (!confirmed) return
    await performSessionMutation(
      () =>
        fetch(`/api/session/${sessionId}/languages/${language.id}`, {
          method: 'DELETE',
        }),
      { successMessage: '語言已刪除' },
    )
  }

  const changePublicAccess = async (links) => {
    if (!sessionId || changingAccess) return
    const ending = links === 'end'
    const notice = ending
      ? '確定要結束整場活動嗎？所有場次的觀眾與投影連結會立即停用，並停止收音。劇本、翻譯、設定與錄音都會保留。'
      : links === 'rotate'
        ? '要更新所有場次的 QR Code 並立即顯示目前字幕嗎？舊觀眾連結、自訂入口和投影連結都會失效，請重新分享。'
        : '要沿用原連結並立即顯示目前字幕嗎？先前的觀眾可再次觀看，單獨結束的場次仍會停用。'
    if (!window.confirm(notice)) return
    setChangingAccess(true)
    try {
      await performSessionMutation(
        () => fetch(`/api/session/${sessionId}/${ending ? 'end' : 'reopen'}`, {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: ending ? undefined : JSON.stringify({links}),
        }),
        {successMessage: ending ? '活動已結束，所有觀看權限已收回'
          : links === 'rotate' ? '已重新開放，請從分享面板取得新網址與 QR Code' : '已重新開放，請重新開啟原連結'},
      )
    } catch {
      // performSessionMutation displays the server error.
    } finally {
      setChangingAccess(false)
    }
  }

  const currentLine = lines[liveCurrentIndex] || null
  const manualPositionLabel = autoFollow.manualPositionIndex === liveCurrentIndex
    ? `已手動定位至第 ${liveCurrentIndex + 1} 格`
    : ''
  const isLiveOutput = sessionMeta?.captionMode === 'live'
  const followStatusError = Boolean(autoFollow.history?.error) ||
    ((isLiveOutput || subtitleControlMode === SUBTITLE_CONTROL_MODES.AUTO) && Boolean(transcription.error))
  const showRecognitionPreview = sessionMeta?.automaticLive ||
    (!isLiveOutput && (subtitleControlMode === SUBTITLE_CONTROL_MODES.AUTO || transcription.backgroundFollow))
  const previewOutput = output?.sessionId === sessionId ? output : null
  const currentLineIsDirection = !stageDirectionsAsDialogue && currentLine?.type === 'direction'
  const previewLine = previewOutput?.line || currentLine
  const previewIsDirection = !stageDirectionsAsDialogue && previewLine?.type === 'direction'
  const previewIsLive = previewOutput ? previewOutput.source === 'transcription' : isLiveOutput
  const editingModeLabel = editingModeEnabled && lines.length > 0
    ? currentIndex === liveCurrentIndex
      ? '編輯模式已開啟，清單暫停跟隨 CUE。'
      : `編輯模式：停留在第 ${currentIndex + 1} 行，直播 CUE 在第 ${liveCurrentIndex + 1} 行。`
    : ''
  const comparisonLanguagePreviewNote = comparisonLanguage
    ? `${comparisonLanguage.name} 欄顯示目前字幕清單結果；要更新內容請開啟「工具 → 劇本準備與解析」重新解析。`
    : comparisonLanguageId === ALL_LANGUAGES_OPTION_ID
      ? '全部語言欄顯示目前字幕清單結果；要更新內容請開啟「工具 → 劇本準備與解析」重新解析。'
    : ''

  const transcriptionStatusLabelMap = {
    idle: '待命',
    connecting: '連線中',
    running: '辨識中',
    error: '錯誤',
  }
  const transcriptionStatusLabel =
    transcriptionStatusLabelMap[transcription.status] || transcription.status
  const speakerRecognitionEnabled =
    transcription.speakerRecognitionEnabled === true
  const currentLineMusicActive = isLineMarkedMusic(currentLine)
  const currentLineMusicVisible = musicEffectEnabled && currentLineMusicActive
  const musicRangeAnchorIndex = musicRangeAnchorLineId
    ? lines.findIndex((line) => line?.id === musicRangeAnchorLineId)
    : -1
  const musicSelectionHint =
    musicRangeAnchorIndex >= 0
      ? `最近操作第 ${musicRangeAnchorIndex + 1} 行；一般點擊只切換單行，按住 Shift 點擊可設定整段範圍。`
      : '一般點擊只切換單行；先點一行，再按住 Shift 點擊另一行可設定整段範圍。'
  const transcriptionPreview =
    transcription.text && transcription.text.trim().length > 0
      ? transcription.text
      : transcriptionBusy
        ? '請開始說話…'
        : '尚未啟動即時語音辨識'
  const projectorPreviewLanguages = resolveLanguageDisplayList(
    languages,
    projectorDefaultLanguageId,
    selectedProjectorLanguageMode,
    projectorSecondaryLanguageId,
  )
  const projectorPreviewTexts =
    !displayEnabled
      ? []
    : isLiveOutput
      ? [{id: 'live', text: transcription.text?.trim() || '等待即時字幕'}]
    : currentLineIsDirection
        ? []
        : currentLine
          ? projectorPreviewLanguages
              .map((language) => ({
                id: language.id,
                text: resolveLineText(currentLine, language.id),
              }))
              .filter((entry) => entry.text.trim())
          : [{ id: 'empty', text: '尚未載入字幕' }]
  const projectorStatus = sessionMeta?.projectorStatus || null
  const projectorConnected = projectorStatus?.connected === true
  const projectorRealtimeConnected = projectorStatus?.realtimeConnected === true
  const projectorHealthMessage =
    typeof projectorStatus?.message === 'string' ? projectorStatus.message.trim() : ''
  const projectorStatusMessage = !projectorConnected
    ? projectorHealthMessage || '尚未偵測到投影端連線'
    : !projectorRealtimeConnected
      ? projectorHealthMessage &&
        projectorHealthMessage !== '投影端已斷線'
        ? `${projectorHealthMessage}；目前即時連線已中斷，暫時改用定期同步`
        : '投影端仍有回應，但即時連線已中斷，暫時改用定期同步'
      : projectorHealthMessage || '投影端正常'
  const projectorStatusBadgeLabel = !projectorConnected
    ? '未連線'
    : projectorRealtimeConnected
      ? projectorStatus?.connectionCount > 1
        ? `已連線 ${projectorStatus.connectionCount}`
        : '已連線'
      : '同步中'
  const projectorStatusUpdatedAtLabel = formatStatusTimestamp(
    projectorRealtimeConnected
      ? projectorStatus?.updatedAt
      : projectorStatus?.lastSeenAt || projectorStatus?.updatedAt,
  )
  const projectorStatusLevel = !projectorConnected
    ? projectorStatus?.level || 'warning'
    : !projectorRealtimeConnected
      ? projectorStatus?.level === 'error'
        ? 'error'
        : 'warning'
      : projectorStatus?.level || 'idle'
  const projectorPreviewStyle = {
    '--projector-preview-scale': Math.max(projectorLayout.fontSizePercent, 0) / 100,
    '--projector-preview-width': `${projectorLayout.widthPercent}%`,
    '--projector-preview-left': `${50 + projectorLayout.offsetX * 0.8}%`,
    '--projector-preview-top': `${50 + projectorLayout.offsetY * 0.9}%`,
  }
  const previewRoleColor =
    !isLiveOutput && roleColorEnabled && currentLine?.type !== 'direction'
      ? roleToColor(currentLine?.role, sessionMeta?.roleColors?.[currentLine?.role])
      : ''
  const canMoveToPreviousLine = connected && lines.length > 0 && (pendingIndex ?? liveCurrentIndex) > 0
  const canMoveToNextLine =
    connected && lines.length > 0 && (pendingIndex ?? liveCurrentIndex) < lines.length - 1

  const followSettingsButton = (
    <button type="button" className="subtle-button" onClick={() => setActivePanel(isLiveOutput && !sessionMeta?.automaticLive ? 'live' : 'follow')}>
      {isLiveOutput && !sessionMeta?.automaticLive ? '即時字幕設定' : '跟戲設定'}
    </button>
  )
  const editHistoryControls = (
    <div className="script-history-controls" role="group" aria-label="編輯紀錄">
      <button
        type="button"
        className="subtle-button"
        onClick={handleUndo}
        disabled={!historyState.canUndo}
        title="復原：⌘ Z（Mac）／Ctrl Z（Windows）"
        aria-keyshortcuts="Meta+Z Control+Z"
      >
        ↶ 復原
      </button>
      <button
        type="button"
        className="subtle-button"
        onClick={handleRedo}
        disabled={!historyState.canRedo}
        title="重做：⌘ Shift Z（Mac）／Ctrl Shift Z 或 Ctrl Y（Windows）"
        aria-keyshortcuts="Meta+Shift+Z Control+Shift+Z Control+Y"
      >
        ↷ 重做
      </button>
    </div>
  )
  const followLanguageDetails = (
    <>
      <span>{isLiveOutput ? '座談語言' : '演出語言'}：{transcription.sourceLanguages.find(language => language.code === transcription.language)?.name || '中文'}</span>
      {!isLiveOutput && <span>跟戲劇本：{transcription.followingScript?.languageName || '尚未指定'}</span>}
    </>
  )

  if (!authReady) {
    return (
      <div className="page">
        <div className="home-intro">載入控制端中…</div>
      </div>
    )
  }

  if (!user) {
    return null
  }

  if (!sessionId) {
    return (
      <div className="page">
        <div className="home-intro">
          <p>請先從首頁選擇一個節目。</p>
          <button type="button" onClick={() => navigate('/')}>
            返回節目列表
          </button>
        </div>
      </div>
    )
  }

  return (
    <div
      className={`control-page cue-workspace ${editingModeEnabled ? 'editing-layout' : ''} ${rightPanelCollapsed ? 'right-panel-collapsed' : ''}`}
      style={{'--cue-language-columns': visibleLanguages.length}}
    >
      <header className="workspace-header">
        <div className="workspace-identity">
          <button type="button" className="subtle-button" onClick={() => navigate('/')}>字幕機</button>
          <h1>{sessionMeta?.title || '未命名節目'}</h1>
          <label className="workspace-scene">場次
            <select aria-label="目前控制場次" disabled={changingAccess} value={selectedCellId || ''} onChange={event => handleSelectCell(event.target.value)}>
              {cells.map(cell => <option key={cell.id} value={cell.id} disabled={Boolean(cell.endedAt)}>
                {cell.name}{cell.endedAt ? '（已結束）' : ''}
              </option>)}
            </select>
          </label>
        </div>
        <nav className="workspace-nav" aria-label="控制端工具">
          <button type="button" className={`subtle-button ${editingModeEnabled ? 'active' : ''}`} aria-pressed={editingModeEnabled}
            onClick={() => handleEditingModeChange({target: {checked: !editingModeEnabled}})}>{editingModeEnabled ? '完成編輯' : '編輯'}</button>
          <div ref={toolsRef} className="workspace-tools">
            <button type="button" className="subtle-button" aria-expanded={toolsOpen} onClick={() => setToolsOpen(previous => !previous)}>工具 ▾</button>
            {toolsOpen && <div className="workspace-tools-menu">
              {TOOL_PANELS.map(panel => <button type="button" key={panel} onClick={() => {setActivePanel(panel); setToolsOpen(false)}}>{WORKSPACE_PANELS[panel]}</button>)}
            </div>}
          </div>
          <button type="button" className="subtle-button" onClick={() => setActivePanel('settings')}>設定</button>
          <button type="button" className="subtle-button" onClick={() => setActivePanel('share')}>分享</button>
          <button type="button" className="subtle-button" aria-pressed={!rightPanelCollapsed} onClick={() => setRightPanelCollapsed(previous => !previous)}>預覽</button>
        </nav>
        <div className="performance-strip" aria-label="演出狀態">
          <strong role="status" className={connected ? 'online' : 'offline'}>
            {connected ? '已連線' : controlLink === 'offline' ? '控台斷線 · 已暫停切句' : '同步中 · 已暫停切句'}
          </strong>
          <span className="performance-scene">{selectedCell?.name}</span>
          <strong className="performance-cue" title="伺服器已確認的位置，投影連線狀態另列">
            {activityEnded ? '活動已結束' : !connected ? '等待同步' : !displayEnabled ? '已遮蔽' :
              isLiveOutput ? '即時字幕' : !lines.length ? '尚無字幕' : pendingIndex !== null ? `準備播出 ${pendingIndex + 1}` : `播出中 ${liveCurrentIndex + 1}`}
          </strong>
          <span>{selectedCell?.endedAt ? '本場觀看已結束' : `觀眾連線 ${connected ? audienceCount : '—'}`}</span>
          <span className={connected && (!projectorRealtimeConnected || projectorStatusLevel === 'error') ? 'attention' : ''}
            title={projectorStatusMessage}>投影{connected ? projectorRealtimeConnected ? projectorStatusLevel === 'error' ? '異常' : '已連線' : '未連線' : '待確認'}</span>
          <span className={followStatusError ? 'attention' : ''}>麥克風{audioBriefLabel}</span>
          {connected && <button type="button" className={serverLoad?.warning ? 'offline' : 'load-button'}
            aria-haspopup="dialog" onClick={() => setAudioDiagnosticsOpen(true)}
            title="查看伺服器 CPU、記憶體及事件迴圈延遲">
            {!serverLoad ? '負載待確認' : serverLoad.warning ? '伺服器負載偏高' : `伺服器 ${serverLoad.lag} ms`}
          </button>}
          {saveState === 'error'
            ? <button type="button" className="offline" disabled={!connected} onClick={() => socketRef.current?.emit('control:retry-save', {sessionId})}>儲存失敗 · 重試</button>
            : <span className="save-indicator">{!connected ? '儲存待確認' : saveState === 'saved' ? '已儲存' : saveState === 'saving' ? '儲存中…' : '等待儲存狀態'}</span>}
        </div>
      </header>
      <WorkspaceDialog open={Boolean(activePanel)} title={WORKSPACE_PANELS[activePanel] || '設定'} onClose={() => setActivePanel(null)}>
        {saveState === 'error' && <p role="alert" className="recording-error">儲存失敗，正在自動重試。請先不要關閉頁面，可至「工具 → 匯入、備份與匯出」匯出副本。</p>}
        {status.message && saveState !== 'error' && <p className={`workspace-panel-notice ${status.kind === 'error' ? 'recording-error' : ''}`} role="status">{status.message}</p>}
<ControlSection panel="settings" activePanel={activePanel} title="節目" defaultOpen>
                <div className="input-group">
                  <label htmlFor="program-title">節目名稱</label>
                  <div className="viewer-alias-editor">
                    <input
                      id="program-title"
                      type="text"
                      value={programTitleInput}
                      maxLength={60}
                      onChange={(event) => setProgramTitleInput(event.target.value)}
                    />
                    <button type="button" onClick={handleSaveProgramTitle}>
                      儲存
                    </button>
                  </div>
                </div>
              </ControlSection>
<ControlSection panel="settings" activePanel={activePanel} title="系統連線" defaultOpen>
              <div className="input-group">
                <label htmlFor="openai-key">OpenAI API Key</label>
                <input
                  id="openai-key"
                  type="password"
                  placeholder="sk-..."
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value.trim())}
                />
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={rememberKey}
                    onChange={(event) => setRememberKey(event.target.checked)}
                  />
                  在此裝置記住 API Key
                </label>
              </div>
            </ControlSection>
<ControlSection panel="share" activePanel={activePanel} title="分享與投影連結" defaultOpen>
              <div className="input-group">
                <label htmlFor="viewer-alias">目前場次觀眾網址</label>
                <p className="input-note">
                  {activityEnded ? '目前所有連結均已停用。請到「設定 → 活動管理」重新開放。'
                    : selectedCell?.endedAt ? '此場次已結束。請到「設定 → 場次、角色與語言」重新開放此場次。'
                    : '每個場次都有固定網址與 QR code，預設開啟單行。持有連結的人可切換多行，跟隨目前字幕或拖移查看前後文，點「直播」即可回到目前位置。'}
                </p>
                <div className="viewer-link">
                  <span>{viewerShareUrl || '尚未載入場次'}</span>
                  <button type="button" onClick={handleCopyViewerLink}>
                    複製
                  </button>
                </div>
                <div className="viewer-alias-editor">
                  <span className="viewer-alias-prefix">{viewerAliasBaseUrl}</span>
                  <input
                    id="viewer-alias"
                    type="text"
                    placeholder="例如 first-show 或 第一場"
                    value={viewerAliasInput}
                    maxLength={48}
                    onChange={(event) => setViewerAliasInput(event.target.value)}
                  />
                  <button type="button" onClick={handleSaveViewerAlias}>
                    儲存入口名稱
                  </button>
                  <button
                    type="button"
                    className="subtle-button"
                    onClick={handleClearViewerAlias}
                    disabled={!sessionMeta?.viewerAlias}
                  >
                    清除
                  </button>
                </div>
                <p className="input-note">
                  {sessionMeta?.legacyViewerCellId
                    ? legacyViewerCell ? `舊版節目入口已固定在「${legacyViewerCell.name}」。其他場次請分享各自的網址。` : '舊版節目入口的場次已刪除，請改用場次網址。'
                    : '此節目入口保留供舊連結使用，新觀眾請使用上方目前場次的固定網址。'}
                </p>
                <div className="viewer-link viewer-link-secondary">
                  <span>{prompterUrl || '尚未載入節目'}</span>
                  <button type="button" onClick={handleCopyPrompterLink}>
                    複製提詞模式連結
                  </button>
                </div>
                {viewerShareUrl && (
                  <div className="qr-preview-card">
                    <img src={qrCodeUrl} alt="Viewer QR Code" />
                    <button type="button" onClick={handleDownloadQrCode}>
                      下載 QR code
                    </button>
                  </div>
                )}
              </div>

              <div className="input-group">
                <label>投影端網址</label>
                <div className="viewer-link">
                  <span>{projectorUrl || '尚未載入節目'}</span>
                  <button type="button" onClick={handleCopyProjectorLink}>
                    複製
                  </button>
                </div>
                <div className="projector-link-actions">
                  <button type="button" className="subtle-button" onClick={handleOpenProjectorWindow}>
                    開啟投影頁
                  </button>
                </div>
                <span className="input-note">
                  請使用延伸桌面，將投影頁移到外接螢幕後點右上角隱藏熱區切換全螢幕。投影端預設固定顯示劇本，不會再自動被即時語音覆蓋。
                </span>
              </div>
            </ControlSection>
<ControlSection panel="settings" activePanel={activePanel} title="場次、角色與語言" defaultOpen>
            <div className="input-group">
              <div className="section-header-inline">
                <label>場次</label>
                <button type="button" className="subtle-button" onClick={handleCreateCell}>
                  新增場次
                </button>
              </div>
              <span className="input-note">
                {activityEnded ? '整場活動已結束。請先到「活動管理」重新開放整場活動。'
                  : '結束單一場次只會停用該場的觀眾連結。投影和收音會繼續，下一場請手動啟用。'}
              </span>
              <div className="cell-list">
                {cells.map((cell) => (
                  <div
                    key={cell.id}
                    className={`cell-card ${cell.id === selectedCellId ? 'active' : ''}`}
                  >
                    <div className="cell-access-row">
                      <button type="button" className="cell-main-button"
                        disabled={changingAccess || Boolean(cell.endedAt) || cell.id === selectedCellId}
                        onClick={() => handleSelectCell(cell.id)}>
                        <strong>{cell.name}</strong>
                        <span>
                          <b className={cell.endedAt || activityEnded ? 'cell-ended' : 'cell-status'}>
                            {cell.endedAt ? '已結束' : activityEnded ? '活動已結束'
                              : cell.id !== selectedCellId ? '尚未開始' : displayEnabled ? '演出中' : '字幕已遮蔽'}
                          </b>
                          {cell.id === selectedCellId && ' · 目前控制場次'} · {cell.lineCount || 0} 行字幕
                        </span>
                      </button>
                      {!activityEnded && <div className="cell-card-actions">
                        {!cell.endedAt && cell.id !== selectedCellId && (
                          <button type="button" disabled={changingAccess} onClick={() => handleSelectCell(cell.id)}>啟用場次</button>
                        )}
                        <button type="button" className={cell.endedAt ? '' : 'subtle-button danger-button'}
                          disabled={changingAccess} onClick={() => changeCellAccess(cell)}>
                          {cell.endedAt ? '重新開放' : '結束此場次'}
                        </button>
                      </div>}
                    </div>
                    <div className="cell-card-actions">
                      <button
                        type="button"
                        className="subtle-button"
                        onClick={() => handleCopyCellViewerLink(cell)}
                      >
                        複製觀眾連結
                      </button>
                      <button
                        type="button"
                        className="subtle-button"
                        onClick={() => handleDownloadCellQrCode(cell)}
                      >
                        下載 QR
                      </button>
                      <button
                        type="button"
                        className="subtle-button"
                        onClick={() => handleRenameCell(cell)}
                      >
                        重新命名
                      </button>
                      <button
                        type="button"
                        className="subtle-button danger-button"
                        onClick={() => handleDeleteCell(cell)}
                        disabled={cells.length <= 1}
                      >
                        刪除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="input-group">
              <div className="section-header-inline">
                <label>角色</label>
                <button type="button" className="subtle-button" onClick={handleAddRole}>
                  新增角色
                </button>
              </div>
              <div className="language-pill-list">
                {existingRoleOptions.length === 0 && (
                  <span className="input-note">尚未建立角色</span>
                )}
                {existingRoleOptions.map((roleName) => (
                  <div key={roleName} className="language-pill">
                    <RoleColorPicker role={roleName} color={sessionMeta?.roleColors?.[roleName]}
                      enabled={roleColorEnabled} onSave={handleRoleColor} />
                    <span>{roleName}</span>
                    <button
                      type="button"
                      className="language-pill-rename"
                      onClick={() => handleRenameRole(roleName)}
                    >
                      改名
                    </button>
                    <button
                      type="button"
                      className="language-pill-delete"
                      onClick={() => handleDeleteRole(roleName)}
                    >
                      刪除
                    </button>
                  </div>
                ))}
              </div>
              <span className="input-note">
                點選色塊可調整角色字幕顏色。所有場次共用設定，改名會保留自訂顏色。
              </span>
            </div>

            <div className="input-group">
              <div className="section-header-inline">
                <label>語言</label>
                <button type="button" className="subtle-button" onClick={handleAddLanguage}>
                  新增語言
                </button>
              </div>
              <div className="language-pill-list">
                {languages.map((language) => (
                  <div key={language.id} className="language-pill">
                    <span>{language.name}</span>
                    <button
                      type="button"
                      className="language-pill-rename"
                      onClick={() => handleRenameLanguage(language)}
                    >
                      改名
                    </button>
                    {language.id !== 'primary' && (
                      <button
                        type="button"
                        className="language-pill-delete"
                        onClick={() => handleDeleteLanguage(language)}
                      >
                        刪除
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <span className="input-note">
                語言名稱會同步顯示在檢視端的語言切換選單。
              </span>
            </div>


            </ControlSection>
<ControlSection panel="script" activePanel={activePanel} title="貼上與解析" defaultOpen>
            <div className="input-group script-parse-model-card">
              <label htmlFor="script-parse-model">劇本解析／全文對齊模型</label>
              <select
                id="script-parse-model"
                disabled={parsingPrimary || Boolean(parsingLanguageId)}
                value={scriptParseModel}
                onChange={(event) => setScriptParseModel(event.target.value)}
              >
                {SCRIPT_PARSE_MODEL_OPTIONS.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.name}
                  </option>
                ))}
              </select>
              <span className="input-note">
                {selectedScriptParseModel.description}；全文對齊會使用此模型進行分配與覆核。
              </span>
            </div>

            <form className="input-group" onSubmit={handleParsePrimaryScript}>
              <label htmlFor="script-text-primary">{primaryLanguageName} 劇本文字</label>
              <textarea
                id="script-text-primary"
                rows={8}
                placeholder={`貼上 ${primaryLanguageName} 全文，系統會解析角色、分段並寫入目前場次。`}
                value={primaryScriptInput}
                onChange={(event) =>
                  setDraftInputValue(selectedCellId, 'primary', event.target.value)
                }
              />
              <span className="input-note">
                系統會先分段，再審核語意切點；連續舞台指示合併成一格。角色會保留，可設定顏色區分。
              </span>
              <button
                type="submit"
                disabled={parsingPrimary || Boolean(parsingLanguageId) || clearingSubtitles || !selectedCellId}
              >
                {parsingPrimary ? '解析中…' : `解析 ${primaryLanguageName}`}
              </button>
            </form>

            {extraLanguages.map((language) => (
              <form
                key={language.id}
                className="input-group language-parse-card"
                onSubmit={(event) => handleParseLanguageScript(event, language.id)}
              >
                <label htmlFor={`language-input-${language.id}`}>
                  {language.name}
                </label>
                <textarea
                  id={`language-input-${language.id}`}
                  rows={5}
                  placeholder={`貼上 ${language.name} 完整譯文，系統會參考整篇原文與譯文，分配到既有字幕格並覆核。`}
                  disabled={parsingPrimary || Boolean(parsingLanguageId)}
                  value={getDraftInputValue(selectedCellId, language.id)}
                  onChange={(event) =>
                    setDraftInputValue(selectedCellId, language.id, event.target.value)
                  }
                />
                <span className="input-note">
                  保留原文格子與譯文語序，允許相鄰多格合起來語意一致；只分配既有譯文，不重新翻譯。
                </span>
                <button
                  type="submit"
                  disabled={
                    Boolean(parsingLanguageId) || parsingPrimary ||
                    clearingSubtitles ||
                    !selectedCellId || !lines.some(line => line.type !== 'direction' && line.text?.trim())
                  }
                >
                  {parsingLanguageId === language.id
                    ? `${alignmentPhase || '全文對齊'}中…`
                    : `${language.name} 依原文字幕格全文對齊`}
                </button>
              </form>
            ))}
            </ControlSection>
<ControlSection panel="backup" activePanel={activePanel} title="匯入與備份" defaultOpen>
            <div className="input-group">
              <label>翻譯用簡易 JSON</label>
              <div className="json-actions">
                <button type="button" onClick={handleExportPrimarySimpleJson}>
                  匯出原語言簡易 JSON
                </button>
              </div>
              <label htmlFor="simple-import-language">匯入到指定語言</label>
              <select
                id="simple-import-language"
                value={simpleImportLanguageId}
                disabled={!extraLanguages.length}
                onChange={(event) => setSimpleImportLanguageId(event.target.value)}
              >
                {!extraLanguages.length && <option value="">請先新增第二語言</option>}
                {extraLanguages.map((language) => (
                  <option key={language.id} value={language.id}>
                    {language.name}
                  </option>
                ))}
              </select>
              <div className="json-actions">
                <button
                  type="button"
                  disabled={!simpleImportLanguageId || !selectedCellId}
                  onClick={() => simpleLanguageInputRef.current?.click()}
                >
                  匯入到所選語言
                </button>
                <input
                  ref={simpleLanguageInputRef}
                  type="file"
                  accept=".json,application/json"
                  style={{ display: 'none' }}
                  onChange={handleImportSimpleLanguageJson}
                />
              </div>
              <span className="input-note">
                格式只包含 id 與 text；系統依 id 更新所選語言，空白、重複或找不到的項目會略過，不會修改原語言及其他字幕資料。
              </span>
            </div>

            <div className="input-group">
              <label>目前場次 JSON 匯入 / 匯出</label>
              <div className="json-actions">
                <button type="button" onClick={() => jsonInputRef.current?.click()}>
                  匯入目前場次 JSON
                </button>
                <button type="button" onClick={handleExportJson}>
                  匯出目前場次 JSON
                </button>
                <input
                  ref={jsonInputRef}
                  type="file"
                  accept=".json,application/json"
                  style={{ display: 'none' }}
                  onChange={handleImportJson}
                />
              </div>
              <span className="input-note">
                這裡只會處理目前選取場次的內容，不包含整個節目設定。
              </span>
            </div>

            <div className="input-group">
              <strong>演出前劇本版本</strong>
              <p className="input-note">每場首次連接觀眾或投影、或首次切句時自動備份，保留最近五份。下載後使用下方「匯入節目備份 JSON」還原為新節目，不影響播出。僅含該場劇本、語言與角色。</p>
              {showBackups.map(entry => <a key={entry.id} href={`/api/session/${sessionId}/show-backups/${entry.id}`} download>
                下載 {entry.name} · {new Date(entry.at).toLocaleString('zh-TW')}
              </a>)}
              {!showBackups.length && <small>尚無自動備份</small>}
              <label>節目備份 JSON</label>
              <div className="json-actions">
                <button
                  type="button"
                  onClick={() => sessionBackupInputRef.current?.click()}
                  disabled={importingSessionBackup}
                >
                  {importingSessionBackup ? '匯入中…' : '匯入節目備份 JSON'}
                </button>
                <button type="button" onClick={handleExportSessionBackup}>
                  匯出節目備份 JSON
                </button>
                <input
                  ref={sessionBackupInputRef}
                  type="file"
                  accept=".json,application/json"
                  style={{ display: 'none' }}
                  onChange={handleImportSessionBackup}
                />
              </div>
              <span className="input-note">
                可直接在控制端匯入或匯出整個節目的語言、所有場次、字幕內容與投影設定。錄音分析資料請另外在「參考錄音」匯出，音檔請自行備份。
              </span>
            </div>
            </ControlSection>
<ControlSection panel="recordings" activePanel={activePanel} title="彩排錄音與比對診斷" defaultOpen>
              <RecordingsPanel sessionId={sessionId} cellId={selectedCellId} lines={lines}
                referenceAudio={autoFollow.referenceAudio} microphoneActive={micDiagnostics.active} visible={activePanel === 'recordings'}
                diagnosticsEnabled={transcription.acousticDiagnostics}
                performanceLanguage={transcription.language || 'zh-TW'} sourceLanguages={transcription.sourceLanguages}
                followingScript={transcription.followingScript || sessionMeta?.followingScript} languages={languages} apiKey={apiKey}/>
            </ControlSection>
<ControlSection panel={['follow', 'live']} activePanel={activePanel} title={activePanel === 'live' ? '即時字幕與座談設定' : '自動跟戲與收音設定'} defaultOpen>
            <div className="input-group transcription-panel">
              <label>即時語音辨識（雲端）</label>
              {activePanel === 'follow' && (
                <>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={keepBackgroundFollow}
                      onChange={event => socketRef.current?.emit('setKeepBackgroundFollow', {sessionId, enabled: event.target.checked})} />
                    手動接管後繼續背景辨識
                  </label>
                  <span className="input-note">接管後由你換格，背景辨識仍會記錄定位結果並產生辨識費用。</span>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={scriptEndStop.enabled}
                      onChange={event => socketRef.current?.emit('setScriptEndStop', {sessionId, enabled: event.target.checked})} />
                    劇本結尾確認後停止收音
                  </label>
                  {scriptEndStop.enabled && <label>結尾口白（選填，至少 4 字）
                    <input type="text" maxLength={80} key={`${sessionId}:${scriptEndStop.phrase}`}
                      defaultValue={scriptEndStop.phrase}
                      onBlur={event => {
                        const input = event.currentTarget
                        const phrase = input.value.trim()
                        if (phrase === scriptEndStop.phrase) return
                        socketRef.current?.emit('setScriptEndStop', {sessionId, phrase}, result => {
                          if (result?.ok) return
                          input.value = scriptEndStop.phrase
                          setStatus({kind: 'error', message: result?.reason || '結尾口白儲存失敗'})
                        })
                      }}
                      onKeyDown={event => {if (event.key === 'Enter') event.currentTarget.blur()}} />
                    <span className="input-note">留空時核對最後一格的完整句尾。如果最後一格含有舞台指示，請填入該格最後實際念出的詞句。</span>
                  </label>}
                  <label className="checkbox-row">
                    <input type="checkbox" checked={silenceTimeout.enabled}
                      onChange={event => socketRef.current?.emit('setSilenceTimeout', {sessionId, enabled: event.target.checked})} />
                    長時間無聲時切回手動
                  </label>
                  <label htmlFor="silence-timeout-minutes">無聲多久後停止收音（分鐘）</label>
                  <input id="silence-timeout-minutes" type="number" min="1" max="120" step="1"
                    key={`${sessionId}:${silenceTimeout.minutes}`} defaultValue={silenceTimeout.minutes}
                    disabled={!silenceTimeout.enabled}
                    onBlur={event => {
                      const minutes = event.target.valueAsNumber
                      if (!event.target.validity.valid || !Number.isInteger(minutes)) {
                        event.target.value = silenceTimeout.minutes
                        return
                      }
                      if (minutes !== silenceTimeout.minutes) socketRef.current?.emit('setSilenceTimeout', {sessionId, minutes})
                    }}
                    onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
                </>
              )}
              <label htmlFor="transcription-provider">辨識引擎</label>
              <select
                id="transcription-provider"
                value={transcription.provider}
                disabled={transcriptionBusy}
                onChange={(event) => {
                  const provider = event.target.value
                  setTranscription((prev) => ({
                    ...prev,
                    provider,
                    model:
                      provider === 'deepgram'
                        ? 'nova-3'
                        : DEFAULT_TRANSCRIPTION_MODEL,
                    dualChannelEnabled: provider === 'openai',
                    speakerRecognitionEnabled:
                      prev.speakerRecognitionEnabled === true,
                  }))
                }}
              >
                <option value="deepgram">Deepgram Nova-3（建議）</option>
                <option value="openai">OpenAI（備援）</option>
              </select>
              <label htmlFor="transcription-source-language">{activePanel === 'live' ? '即時字幕／座談語言' : '演出語言（現場辨識）'}</label>
              <select
                id="transcription-source-language"
                value={activePanel === 'live' && !isLiveOutput ? liveLanguage || sessionMeta?.discussionLanguage || transcription.language || 'zh-TW' : transcription.language || 'zh-TW'}
                disabled={transcription.backgroundFollow || transcription.status === 'connecting'}
                onChange={event => {
                  if (activePanel === 'live') setLiveLanguage(event.target.value)
                  if (activePanel !== 'live' || isLiveOutput) void handleTranscriptionLanguageChange(event)
                }}
              >
                {transcription.sourceLanguages.map((language) => (
                  <option key={language.code} value={language.code}>
                    {language.name}
                  </option>
                ))}
              </select>
              <span className="input-note">
                {activePanel === 'live' ? '座談語言會與演出設定分開保存；返回劇本時恢復原演出語言與 CUE。'
                  : '單語辨識、劇本欄自動選擇與錄音匯入預設使用此語言。辨識中切換會保留已完成字幕，重新連線與定位。'}
              </span>
              {activePanel === 'follow' && sessionMeta?.mixedRecognition && recognitionLanguageHints.length > 0 &&
                <MixedRecognitionSettings key={sessionId} sessionId={sessionId} socketRef={socketRef}
                  settings={sessionMeta.mixedRecognition} options={recognitionLanguageHints} busy={transcriptionBusy}/>}
              <div className="input-group" hidden={activePanel !== 'follow'}>
              <label htmlFor="following-script-language">跟戲使用的劇本欄</label>
              <select id="following-script-language"
                value={transcription.followingScript?.explicit ? transcription.followingScript.languageId || '' : ''}
                disabled={transcription.status === 'connecting'} onChange={handleFollowingScriptLanguageChange}>
                <option value="">自動選擇{transcription.followingScript?.languageName ? `（${transcription.followingScript.languageName}）` : '（請確認語言名稱或手動指定）'}</option>
                {languages.map(language => <option key={language.id} value={language.id}>{language.name}</option>)}
              </select>
              {transcription.followingScript?.message && <p className="input-note" role="status">{transcription.followingScript.message}</p>}
              </div>
              <fieldset className="translation-language-access" hidden={activePanel !== 'live'}>
                <legend>觀眾可選擇的即時翻譯</legend>
                <div className="translation-language-access-grid">
                  {transcription.translationLanguages
                    .filter(
                      (language) =>
                        language?.code?.toLowerCase() !==
                        (transcription.language || 'zh-TW').toLowerCase(),
                    )
                    .map((language) => {
                      const demand = Number(
                        transcription.translationDemand?.[language.code],
                      )
                      return (
                        <label
                          className="translation-language-access-option"
                          key={language.code}
                        >
                          <input
                            type="checkbox"
                            checked={transcription.allowedTranslationLanguageCodes.includes(
                              language.code,
                            )}
                            onChange={(event) =>
                              handleViewerTranslationLanguageAccessChange(
                                language.code,
                                event.target.checked,
                              )
                            }
                          />
                          <span>{language.name}</span>
                          <small>{demand > 0 ? `${demand} 人` : '0 人'}</small>
                        </label>
                      )
                    })}
                </div>
                <span className="input-note">
                  原文永遠保留。取消語言後，正在使用的觀眾會立即切回原文，且停止新的翻譯工作。
                </span>
              </fieldset>
              {activePanel !== 'live' && <ScriptRecognitionSettings key={sessionId} sessionId={sessionId} socketRef={socketRef}
                vocabulary={transcription.scriptVocabulary} diagnostics={transcription.acousticDiagnostics} semantic={transcription.semanticFollow}/>}
              {activePanel === 'follow' && sessionMeta &&
                <PerformanceFollowPanel key={`${sessionId}:${sessionMeta.selectedCellId}`} session={sessionMeta} lines={lines} socketRef={socketRef}
                  runtime={autoFollow.performance} currentIndex={liveCurrentIndex}
                  onManual={() => handleSetSubtitleControlMode(SUBTITLE_CONTROL_MODES.MANUAL)}
                  active={subtitleControlMode === SUBTITLE_CONTROL_MODES.AUTO && transcription.active}/>}
              <label htmlFor="transcription-context">辨識主題 / 術語提示</label>
              <textarea
                id="transcription-context"
                rows={4}
                maxLength={600}
                placeholder="少量主題或關鍵詞可以填在這裡。完整節目介紹可在下方擷取。"
                value={transcription.transcriptionContext}
                disabled={transcriptionBusy}
                onChange={handleTranscriptionContextChange}
                onBlur={() => {
                  void persistTranscriptionContext()
                }}
              />
              {(activePanel === 'follow' || activePanel === 'live') &&
                <RecognitionBriefSettings key={sessionId} sessionId={sessionId} apiKey={apiKey}/>}
              {activePanel === 'live' && <span className="input-note">
                座談字幕會使用劇場與文化藝術術語。可在上方補充劇名、人名或作品專有詞。
              </span>}
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={speakerRecognitionEnabled}
                  disabled={transcriptionBusy}
                  onChange={(event) => {
                    setTranscription((prev) => ({
                      ...prev,
                      speakerRecognitionEnabled: event.target.checked,
                    }))
                  }}
                />
                辨認講者
              </label>
              {activePanel === 'live' && <p className="input-note">啟用後，觀眾與投影同步改為即時字幕；原劇本 CUE 保留，返回時恢復。</p>}
              {activePanel === 'live' && isLiveOutput && <button type="button" className="subtle-button" disabled={captionSwitching} onClick={handleReturnScriptCaptions}>停止即時字幕並返回劇本</button>}
              <div className="transcription-actions">
                <button
                  type="button"
                  onClick={activePanel === 'live' ? handleEnterLiveCaptions : () => handleStartLiveTranscription({autoFollow: true})}
                  disabled={activePanel === 'live' ? captionSwitching || (isLiveOutput && transcriptionBusy) : transcriptionBusy}
                >
                  {activePanel === 'live' && !isLiveOutput ? '切換並開始即時字幕' : transcription.status === 'connecting'
                    ? '連線中…'
                    : transcription.active
                      ? '辨識中'
                      : '開始收音'}
                </button>
                <button
                  type="button"
                  className="subtle-button"
                  onClick={activePanel === 'live' ? handlePauseLiveCaptions : () => handleStopLiveTranscription({autoFollow: true})}
                  disabled={!transcriptionBusy || (activePanel === 'live' && !isLiveOutput)}
                >
                  {activePanel === 'live' ? '暫停收音' : '停止收音'}
                </button>
              </div>
              <div className="transcription-meta">
                <span>狀態：{transcriptionStatusLabel}</span>
                <span>
                  引擎：
                  {transcription.provider === 'deepgram'
                    ? 'Deepgram Nova-3'
                    : 'OpenAI'}
                </span>
                <span>輸出：{transcription.isFinal ? '最終稿' : '即時草稿'}</span>
                <span>講者：{speakerRecognitionEnabled ? '辨認中' : '關閉'}</span>
                {transcription.provider === 'deepgram' && (
                  <>
                    <span>
                      偵測說話：
                      {formatRelativeSeconds(transcription.lastSpeechStartedAt)}
                    </span>
                    <span>
                      暫定文字：
                      {formatRelativeSeconds(transcription.lastInterimAt)}
                    </span>
                    <span>
                      最終文字：
                      {formatRelativeSeconds(transcription.lastFinalAt)}
                    </span>
                  </>
                )}
                {transcription.translationLanguages
                  .filter(
                    (language) =>
                      Number(transcription.translationDemand?.[language.code]) > 0,
                  )
                  .map((language) => (
                    <span key={language.code}>
                      {language.name} 需求：
                      {Number(transcription.translationDemand[language.code])} 人
                      {transcription.translationStatus?.[language.code]?.status ===
                      'pending'
                        ? '（翻譯中）'
                        : transcription.translationStatus?.[language.code]?.status ===
                            'error'
                          ? '（翻譯錯誤）'
                          : ''}
                    </span>
                  ))}
              </div>
              <div
                hidden={activePanel !== 'live'} className={`transcription-preview ${
                  transcription.isFinal ? 'final' : 'partial'
                }`}
              >
                {transcriptionPreview}
              </div>
            </div>
            </ControlSection>
<ControlSection panel="projection" activePanel={activePanel} title="外部字幕語言" defaultOpen><div className="input-group">
              <label>外部字幕預設語言</label>
              <div className="language-default-grid">
                <label className="input-group" htmlFor="viewer-default-language">
                  <span>檢視端預設</span>
                  <select
                    id="viewer-default-language"
                    value={viewerDefaultLanguageId}
                    onChange={handleViewerDefaultLanguageChange}
                  >
                    {languages.map((language) => (
                      <option key={language.id} value={language.id}>
                        {language.name}
                      </option>
                    ))}
                  </select>
                </label>
                <ProjectorLanguageSettings
                  languages={languages}
                  mode={selectedProjectorLanguageMode}
                  languageId={projectorDefaultLanguageId}
                  secondaryLanguageId={projectorSecondaryLanguageId}
                  busy={projectorLanguagesSaving}
                  onLanguagesChange={handleProjectorLanguagesChange}
                  onModeChange={handleProjectorLanguageModeChange}
                />
              </div>
              <span className="input-note">
                檢視端一次顯示一種語言，觀眾可自行切換；投影端最多兩種，可任選上、下排語言，並同步套用到預覽與投影。
              </span>
            </div></ControlSection>
<ControlSection panel="projection" activePanel={activePanel} title="角色、音樂與舞台指示" defaultOpen><div className="projector-preview-toggles">
                <label className="checkbox-row viewer-preview-toggle">
                  <input
                    type="checkbox"
                    checked={roleColorEnabled}
                    onChange={handleToggleRoleColorEnabled}
                  />
                  顏色分辨角色
                </label>
                <label className="checkbox-row viewer-preview-toggle">
                  <input type="checkbox" disabled={!connected} checked={sessionMeta?.blankOnDisconnect === true}
                    onChange={event => socketRef.current?.connected && socketRef.current.emit('setProjectorDisconnect', {sessionId, blank: event.target.checked})} />
                  投影斷線立即黑屏
                </label>
                <p className="input-note">未勾選時短暫保留最後字幕。距離上次權限確認滿 15 秒將清空並重新連線。收到活動結束通知時立即黑屏。</p>
                <label className="checkbox-row viewer-preview-toggle">
                  <input
                    type="checkbox"
                    checked={musicEffectEnabled}
                    onChange={handleToggleMusicEffectEnabled}
                  />
                  開啟「此段有音樂」效果
                </label>
                <label className="checkbox-row viewer-preview-toggle">
                  <input
                    type="checkbox"
                    checked={stageDirectionsAsDialogue}
                    onChange={event => {
                      if (!socketRef.current || !sessionId) return
                      const enabled = event.target.checked
                      setStageDirectionsAsDialogue(enabled)
                      socketRef.current.emit('setStageDirectionsAsDialogue', { sessionId, enabled })
                    }}
                  />
                  將舞台指示當作台詞
                </label>
              </div></ControlSection>
<ControlSection panel="projection" activePanel={activePanel} title="投影版面與輸出" defaultOpen><div className="projector-preview-controls">
              <div className="projector-control-panel projector-control-panel-inline">
                <label className="projector-control-select">
                  <span>投影顯示內容</span>
                  <select
                    value={projectorDisplayMode}
                    onChange={handleProjectorDisplayModeChange}
                  >
                    <option value={PROJECTOR_DISPLAY_MODES.SCRIPT}>
                      固定劇本字幕
                    </option>
                    <option value={PROJECTOR_DISPLAY_MODES.TRANSCRIPTION}>
                      即時語音辨識
                    </option>
                  </select>
                </label>
                <button
                  type="button"
                  className="subtle-button"
                  onClick={handleResetProjectorLayout}
                >
                  重設投影版面
                </button>
              </div>
              <div className="projector-control-grid">
                <div className="projector-control-panel">
                  <span className="projector-control-label">字體大小</span>
                  <div className="projector-stepper">
                    <button
                      type="button"
                      className="projector-step-button"
                      {...getProjectorRepeatHandlers(
                        'fontSizePercent',
                        -PROJECTOR_FONT_STEP,
                      )}
                    >
                      −
                    </button>
                    <label className="projector-layout-input-wrap">
                      <input
                        type="text"
                        inputMode="numeric"
                        pattern="[+-]?[0-9]*"
                        className="projector-layout-input"
                        aria-label="字體大小百分比"
                        value={projectorLayoutInputDrafts.fontSizePercent}
                        onChange={(event) =>
                          handleProjectorLayoutInputChange(
                            'fontSizePercent',
                            event,
                          )
                        }
                        onFocus={() =>
                          handleProjectorLayoutInputFocus('fontSizePercent')
                        }
                        onBlur={() =>
                          handleProjectorLayoutInputBlur('fontSizePercent')
                        }
                        onKeyDown={handleProjectorLayoutInputKeyDown}
                      />
                      <span>%</span>
                    </label>
                    <button
                      type="button"
                      className="projector-step-button"
                      {...getProjectorRepeatHandlers(
                        'fontSizePercent',
                        PROJECTOR_FONT_STEP,
                      )}
                    >
                      +
                    </button>
                  </div>
                </div>
                <div className="projector-control-panel">
                  <span className="projector-control-label">字幕寬度</span>
                  <div className="projector-stepper">
                    <button
                      type="button"
                      className="projector-step-button"
                      {...getProjectorRepeatHandlers(
                        'widthPercent',
                        -PROJECTOR_WIDTH_STEP,
                      )}
                    >
                      −
                    </button>
                    <label className="projector-layout-input-wrap">
                      <input
                        type="text"
                        inputMode="numeric"
                        pattern="[+-]?[0-9]*"
                        className="projector-layout-input"
                        aria-label="字幕寬度百分比"
                        value={projectorLayoutInputDrafts.widthPercent}
                        onChange={(event) =>
                          handleProjectorLayoutInputChange('widthPercent', event)
                        }
                        onFocus={() =>
                          handleProjectorLayoutInputFocus('widthPercent')
                        }
                        onBlur={() =>
                          handleProjectorLayoutInputBlur('widthPercent')
                        }
                        onKeyDown={handleProjectorLayoutInputKeyDown}
                      />
                      <span>%</span>
                    </label>
                    <button
                      type="button"
                      className="projector-step-button"
                      {...getProjectorRepeatHandlers(
                        'widthPercent',
                        PROJECTOR_WIDTH_STEP,
                      )}
                    >
                      +
                    </button>
                  </div>
                </div>
                <div className="projector-control-panel">
                  <span className="projector-control-label">字幕位置</span>
                  <div className="projector-position-readout">
                    左右 {projectorLayout.offsetX} / 上下 {projectorLayout.offsetY}
                  </div>
                  <div className="projector-axis-pad">
                    <span />
                    <button
                      type="button"
                      className="projector-step-button"
                      aria-label="字幕往上移"
                      {...getProjectorRepeatHandlers(
                        'offsetY',
                        -PROJECTOR_POSITION_STEP,
                      )}
                    >
                      ↑
                    </button>
                    <span />
                    <button
                      type="button"
                      className="projector-step-button"
                      aria-label="字幕往左移"
                      {...getProjectorRepeatHandlers(
                        'offsetX',
                        -PROJECTOR_POSITION_STEP,
                      )}
                    >
                      ←
                    </button>
                    <div className="projector-axis-center">位置</div>
                    <button
                      type="button"
                      className="projector-step-button"
                      aria-label="字幕往右移"
                      {...getProjectorRepeatHandlers(
                        'offsetX',
                        PROJECTOR_POSITION_STEP,
                      )}
                    >
                      →
                    </button>
                    <span />
                    <button
                      type="button"
                      className="projector-step-button"
                      aria-label="字幕往下移"
                      {...getProjectorRepeatHandlers(
                        'offsetY',
                        PROJECTOR_POSITION_STEP,
                      )}
                    >
                      ↓
                    </button>
                    <span />
                  </div>
                </div>
              </div>
            </div></ControlSection>
<ControlSection panel="settings" activePanel={activePanel} title="快捷鍵與操作說明" defaultOpen><div className="control-instructions">
              • 上下方向鍵切換字幕
              <br />
              • `Cmd/Ctrl + Z` 復原，`Shift + Cmd/Ctrl + Z` 重做
              <br />
              • 觀眾進入檢視端會先套用預設語言，之後仍可自行切換語言與字級
            </div></ControlSection>
<ControlSection panel="settings" activePanel={activePanel} title="活動管理" defaultOpen>
  {activityEnded ? <>
    <p>活動已結束。所有場次的觀眾與投影連結都已停用，劇本仍可編輯。</p>
    <p className="input-note">重新開放後，單獨結束的場次仍需個別重新開放。建議更新所有場次的 QR Code，並重新分享觀眾與投影連結。沿用連結會讓先前的觀眾也能再次觀看。</p>
    <button type="button" onClick={() => changePublicAccess('rotate')} disabled={changingAccess}>更新 QR Code 並重新開放</button>
    <button type="button" className="subtle-button" onClick={() => changePublicAccess('reuse')} disabled={changingAccess}>沿用原連結重新開放</button>
  </> : <>
    <p>結束後將停用所有場次的觀眾與投影連結。中場休息請使用「遮蔽外部字幕」。</p>
    <button type="button" className="danger-button" onClick={() => changePublicAccess('end')} disabled={changingAccess}>結束整場活動</button>
  </>}
</ControlSection>
<ControlSection panel="script" activePanel={activePanel} title="字幕管理" defaultOpen>            <button
              type="button"
              className="subtle-button danger-button"
              onClick={handleClearCurrentCellSubtitles}
              disabled={
                clearingSubtitles ||
                parsingPrimary ||
                Boolean(parsingLanguageId) ||
                lines.length === 0
              }
            >
              {clearingSubtitles ? '清空中…' : '清空字幕'}
            </button></ControlSection>
      </WorkspaceDialog>
      <section className="script-panel">
        <header className="script-header">
          <div className="script-heading">
            <div className="script-title-line">
              <h2>{isLiveOutput ? editingModeEnabled ? '劇本編輯（即時字幕持續輸出）' : '即時字幕' : '字幕格'}</h2>
              <span className="script-cue-pill">
                {lines.length
                  ? `CUE ${liveCurrentIndex + 1} / ${lines.length}`
                  : '尚未載入'}
              </span>
              {editingModeEnabled && (
                <small className="script-edit-mode-note" title={editingModeLabel || undefined}>編輯中・暫停跟隨</small>
              )}
            </div>
          </div>
          <div className={`workspace-follow-summary${editingModeEnabled ? ' script-edit-toolbar' : ''}`}>
            <label className="script-compare-select" htmlFor="comparison-language-select" hidden={isLiveOutput && !editingModeEnabled}>
              <span>平行檢視</span>
              <select
                id="comparison-language-select"
                value={
                  comparisonLanguageId || extraLanguages[0]?.id || PRIMARY_ONLY_OPTION_ID
                }
                onChange={(event) => setComparisonLanguageId(event.target.value)}
              >
                <option value={PRIMARY_ONLY_OPTION_ID}>只顯示 {primaryLanguageName}</option>
                {extraLanguages.length > 1 && (
                  <option value={ALL_LANGUAGES_OPTION_ID}>顯示全部語言</option>
                )}
                {extraLanguages.map((language) => (
                  <option key={language.id} value={language.id}>
                    {primaryLanguageName} + {language.name}
                  </option>
                ))}
              </select>
            </label>
            {editingModeEnabled ? (
              <>
                <div className="script-edit-primary-actions">
                  {followSettingsButton}
                  {editHistoryControls}
                </div>
                <details className="script-edit-menu">
                  <summary className="subtle-button">
                    <span className="script-edit-shortcuts-label">快捷鍵</span>
                    <span className="script-edit-more-label">更多</span>
                  </summary>
                  <div className="script-edit-menu-panel">
                    <div className="script-edit-overflow-actions">
                      {followSettingsButton}
                      {editHistoryControls}
                    </div>
                    <div>Shift＋Enter 同格換行 · Enter 拆格</div>
                    <div>{musicSelectionHint}</div>
                    <div className="script-edit-language-details">{followLanguageDetails}</div>
                    {comparisonLanguagePreviewNote && <div>{comparisonLanguagePreviewNote}</div>}
                  </div>
                </details>
                <button type="button" className="subtle-button" onClick={handleAddLine}>
                  新增字幕格
                </button>
              </>
            ) : (
              <>
                {followLanguageDetails}
                {followSettingsButton}
              </>
            )}
          </div>
        </header>

        {showRecognitionPreview && (
          <RecognitionPreview status={transcription.status} preview={transcription.recognitionPreview} />
        )}

        {isLiveOutput && !editingModeEnabled && <div className="workspace-live-captions" aria-live="polite">
          <div className="workspace-live-heading"><h2>{sessionMeta?.automaticLive ? '演出即時字幕' : '座談內容'}</h2><span>劇本位置保留在 CUE {(sessionMeta?.resumeCue ?? liveCurrentIndex) + 1}</span></div>
          {(transcription.liveEntries?.length ? transcription.liveEntries : transcription.text?.trim()
            ? transcription.text.split('\n').filter(Boolean).map((text, index) => ({id: index, text, isFinal: transcription.isFinal})) : [])
            .map((entry, index) => <article key={entry.id || index} className={`workspace-live-caption ${entry.isFinal ? 'final' : 'partial'}`}>
              <small>{Number.isInteger(entry.speakerId) ? `講者 ${entry.speakerId + 1} · ` : ''}{entry.isFinal ? '已確認' : '辨識中'}</small><p>{entry.text}</p>
            </article>)}
          {!transcription.text?.trim() && <p className="empty-hint">{transcription.active ? '收音中，等待發言…' : '尚未收音；啟動後將顯示即時字幕'}</p>}
          {transcription.error && <p className="recording-error" role="alert">{transcription.error}</p>}
        </div>}
        <div className="script-column-heading" hidden={isLiveOutput && !editingModeEnabled}>
          <span>字幕格</span><div>{visibleLanguages.map(language => <span key={language.id}>{language.name}</span>)}</div>
        </div>
        <div ref={scriptListRef} onScroll={cueRange.onScroll} className="script-list" hidden={isLiveOutput && !editingModeEnabled}>
          {lines.length === 0 && (
            <div className="empty-state">
              <p className="empty-hint">
                尚未載入字幕，請先解析第一語言劇本、匯入 JSON，或直接新增第一個字幕格。
              </p>
              <button type="button" className="subtle-button" onClick={handleAddLine}>
                新增第一個字幕格
              </button>
            </div>
          )}
          {cueRange.before > 0 && <div aria-hidden="true" style={{height: cueRange.before}} />}
          {cueRange.rows.map((line, offset) => {
            const index = cueRange.start + offset
            const lineText =
              typeof line === 'string' ? line : line?.text ?? ''
            const lineType =
              typeof line === 'object' && line?.type === 'direction'
                ? 'direction'
                : 'dialogue'
            const musicActive = isLineMarkedMusic(line)
            const musicCueId = getMusicCueId(line)
            const previousSameMusicCue =
              musicActive &&
              musicCueId &&
              getMusicCueId(lines[index - 1]) === musicCueId
            const nextSameMusicCue =
              musicActive &&
              musicCueId &&
              getMusicCueId(lines[index + 1]) === musicCueId
            const musicCueTextValue = Object.prototype.hasOwnProperty.call(
              musicCueTextDraftsRef.current,
              musicCueId,
            )
              ? musicCueTextDraftsRef.current[musicCueId]
              : getMusicText(line)
            const translatedCount = extraLanguages.filter(
              (language) => line?.translations?.[language.id]?.trim(),
            ).length
            const pendingAlignments = extraLanguages.filter(language =>
              ['review', 'stale'].includes(line.alignmentReviews?.[language.id]?.status))
            const musicBoundaryLabel = musicActive
              ? !previousSameMusicCue && !nextSameMusicCue
                ? '音樂'
                : !previousSameMusicCue
                  ? '音樂起'
                  : !nextSameMusicCue
                    ? '音樂迄'
                    : '音樂中'
              : ''

            return (
              <div
                key={line.id || `${index}-${lineText.slice(0, 10)}`}
                ref={(node) => {
                  rowRefs.current[index] = node
                }}
                className={`script-line ${
                  currentIndex === index ? 'active' : ''
                } ${liveCurrentIndex === index ? 'live' : ''} ${
                  lineType === 'direction' ? 'direction' : ''
                } ${
                  musicActive ? 'music' : ''
                } ${musicActive && !previousSameMusicCue ? 'music-start' : ''} ${
                  musicActive && !nextSameMusicCue ? 'music-end' : ''
                }`}
                onClick={() => handleJumpToLine(index)}
              >
                <div className="script-line-header">
                  <div className="script-line-tags">
                    <span className="cue-number">{String(index + 1).padStart(3, '0')}</span>
                    <span
                      className={`script-line-type ${
                        lineType === 'direction'
                          ? 'type-direction'
                          : 'type-dialogue'
                      }`}
                    >
                      {lineType === 'direction' ? '舞台' : '台詞'}
                    </span>
                    {line.role && (
                      <span className="script-line-type type-role">
                        {line.role}
                      </span>
                    )}
                    {translatedCount > 0 && (
                      <span className="script-line-type type-language">
                        {translatedCount} 語已填入
                      </span>
                    )}
                    {pendingAlignments.length > 0 && (
                      <span className="script-line-type type-alignment" title={pendingAlignments.map(language => language.name).join('、')}>
                        譯文待確認
                      </span>
                    )}
                    {liveCurrentIndex === index && (
                      <span className="script-line-type type-live">{!connected ? '最後位置' : activityEnded ? '已結束' : displayEnabled ? '播出中' : '已遮蔽'}</span>
                    )}
                    {musicBoundaryLabel && (
                      <span className="script-line-type type-music">
                        {musicBoundaryLabel}
                      </span>
                    )}
                  </div>

                  <div className="script-line-actions">
                    <label
                      className="line-music-toggle"
                      onClick={(lineEvent) => lineEvent.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        checked={musicActive}
                        onChange={(lineEvent) =>
                          handleToggleLineMusic(lineEvent, index)
                        }
                      />
                      音樂
                    </label>
                    <button
                      type="button"
                      className="line-action toggle"
                      onClick={(lineEvent) =>
                        handleToggleLineType(lineEvent, index)
                      }
                      >
                        {lineType === 'direction' ? '改成台詞' : '改成舞台'}
                      </button>
                    {lineType !== 'direction' && (
                      <button
                        type="button"
                        className="line-action role"
                        onClick={(lineEvent) =>
                          handleOpenRoleEditor(lineEvent, index)
                        }
                      >
                        {line.role ? '改角色' : '設定角色'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="line-action delete"
                      onClick={(lineEvent) => handleDeleteLine(lineEvent, index)}
                    >
                      刪除
                    </button>
                  </div>
                </div>

                {musicActive && !previousSameMusicCue && (
                  <label
                    className="music-cue-text-editor"
                    onClick={(lineEvent) => lineEvent.stopPropagation()}
                  >
                    <span>這段顯示文字</span>
                    <input
                      type="text"
                      value={musicCueTextValue}
                      maxLength={MAX_MUSIC_TEXT_CHARS}
                      placeholder={DEFAULT_MUSIC_TEXT}
                      onChange={(lineEvent) =>
                        handleMusicCueTextChange(lineEvent, musicCueId)
                      }
                      onBlur={() => persistMusicCueText(musicCueId)}
                      onKeyDown={(lineEvent) => {
                        lineEvent.stopPropagation()
                        if (lineEvent.key === 'Enter') {
                          lineEvent.preventDefault()
                          lineEvent.currentTarget.blur()
                        }
                      }}
                    />
                    <small>{musicCueTextValue.length}/{MAX_MUSIC_TEXT_CHARS}</small>
                  </label>
                )}

                <div
                  className={`script-line-columns ${
                    visibleLanguages.length === 1 ? 'single-column' : ''
                  }`}
                >
                  {visibleLanguages.map((language) => {
                    const text = getLineLanguageText(line, language.id)
                    const alignmentReview = line.alignmentReviews?.[language.id]
                    const isEditing =
                      editingCell &&
                      (editingCell.lineId
                        ? editingCell.lineId === line.id
                        : editingCell.index === index) &&
                      editingCell.languageId === language.id

                    return (
                      <div key={language.id} className="script-line-column">
                        <div className="script-line-column-label">
                          <div className="script-line-column-label-main">
                            <span>{language.name}</span>
                            {language.id !== 'primary' && (
                              <small>{text.trim() ? '已填入' : '尚未填入'}</small>
                            )}
                          </div>
                          <div className="script-line-language-actions">
                            <button
                              type="button"
                              className="line-language-action add"
                              aria-label={`在${language.name}下方新增字幕格`}
                              title={`在${language.name}下方新增字幕格`}
                              onClick={(event) =>
                                handleInsertLanguageLineAfter(event, index, language)
                              }
                            >
                              +
                            </button>
                            <button
                              type="button"
                              className="line-language-action delete"
                              aria-label={`清除${language.name}此行內容`}
                              title={`清除${language.name}此行內容`}
                              disabled={!text.trim()}
                              onClick={(event) =>
                                handleClearLineLanguage(event, index, language)
                              }
                            >
                              清
                            </button>
                          </div>
                        </div>
                        <EditableSubtitleText
                          text={text}
                          lineId={line.id}
                          isEditing={Boolean(isEditing)}
                          className={`script-line-text ${
                            isEditing ? 'editing' : ''
                          } ${language.id !== 'primary' ? 'translation' : ''}`}
                          onClick={(event) =>
                            handleLineTextClick(event, index, language.id)
                          }
                          onDoubleClick={(event) =>
                            handleLineTextDoubleClick(event, index, language.id)
                          }
                          onBlur={(event) =>
                            handleLineBlur(event, index, line.id, language.id)
                          }
                          onInput={(event) =>
                            handleLineInput(event, line.id, language.id)
                          }
                          onCompositionStart={() =>
                            handleLineCompositionStart(line.id, language.id)
                          }
                          onCompositionEnd={(event) =>
                            handleLineCompositionEnd(event, line.id, language.id)
                          }
                          onKeyDown={(event) =>
                            handleLineKeyDown(event, index, language.id)
                          }
                        />
                        {['review', 'stale'].includes(alignmentReview?.status) && (
                          <div className="alignment-review-note" onClick={event => event.stopPropagation()}>
                            <span>{alignmentReview.status === 'stale' ? '文字已更動，請重新核對。' : '對齊待確認。'} {alignmentReview.reason}</span>
                            <button type="button" className="subtle-button" disabled={Boolean(confirmingAlignmentKey) || Boolean(parsingLanguageId) || parsingPrimary}
                              onClick={event => handleConfirmAlignment(event, line, language)}>
                              {confirmingAlignmentKey === `${line.id}:${language.id}` ? '保存中…' : '已檢查，確認此格'}
                            </button>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
                {lineType !== 'direction' && roleEditor?.index === index && (
                  <div
                    className="script-line-role-editor"
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => handleRoleEditorKeyDown(event, index)}
                  >
                    <label className="script-line-role-field">
                      <span>角色</span>
                      <select
                        value={roleEditor.selection}
                        onChange={handleRoleEditorSelectionChange}
                      >
                        <option value="">無角色</option>
                        {existingRoleOptions.map((roleName) => (
                          <option key={roleName} value={roleName}>
                            {roleName}
                          </option>
                        ))}
                        <option value={NEW_ROLE_OPTION_ID}>新增角色…</option>
                      </select>
                    </label>
                    {roleEditor.selection === NEW_ROLE_OPTION_ID && (
                      <label className="script-line-role-field">
                        <span>新角色名</span>
                        <input
                          type="text"
                          value={roleEditor.customRole}
                          onChange={handleRoleEditorCustomRoleChange}
                          placeholder="輸入角色名"
                          maxLength={48}
                        />
                      </label>
                    )}
                    <div className="script-line-role-actions">
                      <button
                        type="button"
                        className="line-action role-save"
                        onClick={(event) => handleSaveLineRole(event, index)}
                      >
                        儲存角色
                      </button>
                      <button
                        type="button"
                        className="line-action role-cancel"
                        onClick={handleCloseRoleEditor}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
          {cueRange.after > 0 && <div aria-hidden="true" style={{height: cueRange.after}} />}
        </div>
        <div className="script-live-controls">
          <div className="control-actions" role="group" aria-label="字幕操作">
            {isLiveOutput && <>
              <button type="button" disabled={captionSwitching || transcriptionBusy} onClick={handleEnterLiveCaptions}>{transcriptionBusy ? '收音中' : transcription.text?.trim() ? '繼續收音' : '開始收音'}</button>
              <button type="button" className="subtle-button" disabled={!transcriptionBusy} onClick={handlePauseLiveCaptions}>暫停收音</button>
              <button type="button" className="subtle-button" disabled={captionSwitching} onClick={handleReturnScriptCaptions}>返回劇本字幕</button>
            </>}
            <div
              hidden={isLiveOutput} className="subtitle-mode-switch"
              aria-label="字幕控制模式"
              title={`目前為${subtitleControlModeLabel}`}
            >
              <button
                type="button"
                disabled={!connected}
                className={`subtitle-mode-button ${
                  subtitleControlMode === SUBTITLE_CONTROL_MODES.MANUAL
                    ? 'active'
                    : ''
                }`}
                onClick={() =>
                  handleSetSubtitleControlMode(SUBTITLE_CONTROL_MODES.MANUAL)
                }
              >
                手動跟戲
              </button>
              <button
                type="button"
                disabled={!connected}
                className={`subtitle-mode-button ${
                  subtitleControlMode === SUBTITLE_CONTROL_MODES.AUTO
                    ? 'active'
                    : ''
                }`}
                onClick={() =>
                  handleSetSubtitleControlMode(SUBTITLE_CONTROL_MODES.AUTO)
                }
              >
                自動跟戲
              </button>
            </div>
            <button
              type="button"
              className={`toggle-button ${displayEnabled ? 'active' : ''}`}
              disabled={activityEnded || !connected}
              onClick={handleToggleDisplay}
            >
              {activityEnded ? '活動已結束' : displayEnabled ? '遮蔽外部字幕' : '重新顯示字幕'}
            </button>
            <button
              type="button"
              className="subtle-button"
              hidden={isLiveOutput} onClick={() => handleShiftCurrentIndex(-1)}
              disabled={!canMoveToPreviousLine}
            >
              上一句
            </button>
            <button
              type="button"
              className="subtle-button"
              hidden={isLiveOutput} onClick={() => handleShiftCurrentIndex(1)}
              disabled={!canMoveToNextLine}
            >
              下一句
            </button>
            <button
              type="button"
              className={`subtle-button audio-diagnostics-toggle${followStatusError ? ' control-status-error' : ''}`}
              aria-haspopup="dialog"
              onClick={() => setAudioDiagnosticsOpen(true)}
            >
              {followStatusError ? '狀態異常' : '狀態詳情'}
            </button>
            {transcription.backgroundFollow && transcriptionBusy && (
              <button type="button" className="subtle-button" onClick={() => handleStopLiveTranscription({autoFollow: true})}>停止收音</button>
            )}
          </div>
          <div
            className={`status-bar ${
              status.kind === 'success'
                ? 'status-success'
                : status.kind === 'error'
                  ? 'status-error'
                  : ''
            }`}
          >
            <span title={status.message}>{status.message}</span>
          </div>
          <ControlStatusDetails open={audioDiagnosticsOpen} onClose={() => setAudioDiagnosticsOpen(false)}>
            <section className="server-load-details">
              <strong>伺服器負載</strong>
              {connected && serverLoad ? <>
                <div>CPU {serverLoad.cpuPercent}% · 記憶體 {serverLoad.memoryMiB} MiB · 事件迴圈最高延遲 {serverLoad.lag} ms</div>
                <small>每兩秒更新。CPU 以一個核心為 100%。延遲為伺服器忙碌時間，不含觀眾網路。</small>
                {serverLoad.warning && <p role="alert">負載偏高，請分批引導觀眾進場，避免集體重新整理。</p>}
              </> : <p>正在等待伺服器回報</p>}
            </section>
            <ControlStatusSummary live={isLiveOutput}
              automatic={subtitleControlMode === SUBTITLE_CONTROL_MODES.AUTO}
              status={isLiveOutput ? transcriptionStatusLabel : `${autoFollowStatusLabel} · ${transcriptionStatusLabel}`}
              audio={audioBriefLabel}
              progress={manualPositionLabel || (autoFollow.located && Number.isInteger(autoFollow.progressIndex)
                ? `第 ${autoFollow.progressIndex + 1} 格 · ${Math.round(autoFollow.progress * 100)}%`
                : '')}
              confidence={autoFollowConfidenceLabel}
              hint={autoFollow.history?.error || transcription.error || autoFollow.message}
              error={followStatusError}
            />
            <AutoFollowHistory key={sessionId} open={audioDiagnosticsOpen} sessionId={sessionId} historyStatus={autoFollow.history}/>
            <div className="control-status-messages">
              <p className={status.kind === 'error' ? 'control-status-error' : ''}>{status.message || '尚無操作訊息'}</p>
              {transcription.backgroundFollow && transcriptionBusy && <p>手動播放 · 背景辨識中</p>}
              {transcription.error && <p className="control-status-error">{transcription.error}</p>}
              {subtitleControlMode === SUBTITLE_CONTROL_MODES.AUTO && (
                <>
                  <p>{autoFollowStatusLabel} · {transcriptionStatusLabel}{autoFollowConfidenceLabel}</p>
                  {autoFollow.message && <p>{autoFollow.message}</p>}
                  {autoFollow.followingScript && <p>演出語言：{transcription.sourceLanguages.find(language => language.code === autoFollow.followingScript.language)?.name || autoFollow.followingScript.language}
                    {` · 跟戲劇本：${autoFollow.followingScript.languageName || '尚未指定'}`}
                    {autoFollow.followingScript.message && ` · ${autoFollow.followingScript.message}`}
                  </p>}
                  {autoFollow.referenceAudio && <p>錄音比對：{autoFollow.referenceAudio.name || '參考錄音'}
                    {Number.isInteger(autoFollow.referenceAudio.index) && ` · 音訊第 ${autoFollow.referenceAudio.index + 1} 格`}
                    {Number.isFinite(autoFollow.referenceAudio.referenceSeconds) && ` · 錄音 ${autoFollow.referenceAudio.referenceSeconds.toFixed(2)} 秒`}
                    {Number.isInteger(autoFollow.lastCandidateIndex) && ` · 文字候選第 ${autoFollow.lastCandidateIndex + 1} 格`}
                    {autoFollow.referenceAudio.message && ` · ${autoFollow.referenceAudio.message}`}
                    {Number.isFinite(autoFollow.referenceAudio.confidence) && ` · 聲音分數 ${Math.round(autoFollow.referenceAudio.confidence * 100)}%`}
                    {autoFollow.referenceAudio.diagnostics && `／門檻 ${Math.round(autoFollow.referenceAudio.diagnostics.minimumConfidence * 100)}% · 連續命中 ${autoFollow.referenceAudio.diagnostics.supportCount}／${autoFollow.referenceAudio.diagnostics.requiredSupport}`}
                    {autoFollow.referenceAudio.error && ` · ${autoFollow.referenceAudio.error}`}
                  </p>}
                  {Number.isInteger(autoFollow.sequenceIndex) && <p>順序跟隨：保留第 {autoFollow.sequenceIndex + 1} 格位置，持續核對後續台詞。</p>}
                  <p>全文校正：{autoFollow.correctionStatus === 'verified' ? '已核對位置' : autoFollow.correctionStatus === 'pending' ? '候選位置待確認' : '等待明確文字'}{autoFollow.correctionCandidates?.length > 0 && `（${autoFollow.correctionCandidates.map(candidate => `第 ${candidate.index + 1} 格`).join('、')}）`}</p>
                  {Number.isInteger(autoFollow.predictedIndex) && <p>{autoFollow.predictionSource === 'opening' ? '已依短開頭顯示' : '已預推'}第 {autoFollow.predictedIndex + 1} 格，{autoFollow.predictionReview?.index === autoFollow.predictedIndex && autoFollow.predictionReview.status === 'overdue' ? '超過 5 秒仍未確認；保留位置，等待可靠文字定位。' : '等待核對'}</p>}
                  {manualPositionLabel
                    ? <p>{manualPositionLabel}，等待語音核對句內進度。</p>
                    : autoFollow.located && Number.isInteger(autoFollow.progressIndex) && <p>第 {autoFollow.progressIndex + 1} 格進度約 {Math.round(autoFollow.progress * 100)}%</p>}
                  {Number.isInteger(autoFollow.preparedIndex) && <p>準備第 {autoFollow.preparedIndex + 1} 格：{autoFollow.openingHint}</p>}
                  {autoFollow.status === 'searching' && autoFollow.candidates?.length > 1 && <p>核對位置：{autoFollow.candidates.map(candidate => `第 ${candidate.index + 1} 格`).join('、')}</p>}
                  {autoFollow.lastCandidateText && <p>候選字幕：{autoFollow.lastCandidateText}</p>}
                </>
              )}
            </div>
            {audioDiagnosticsVisible && (
              <div className="audio-diagnostics-panel">
                <div>
                  <span>前端麥克風</span>
                  <strong>{micDiagnostics.active ? '已啟動' : '未啟動'}</strong>
                </div>
                <div>
                  <span>前端音量</span>
                  <strong>{micLevelLabel}</strong>
                </div>
                <div>
                  <span>前端送出</span>
                  <strong>{formatRelativeSeconds(micDiagnostics.lastSentAt)}</strong>
                </div>
                <div>
                  <span>Socket 連線</span>
                  <strong>{micDiagnostics.socketConnected ? '已連線' : '未連線'}</strong>
                </div>
                <div>
                  <span>後端 ack</span>
                  <strong>{formatRelativeSeconds(micDiagnostics.lastAckAt)}</strong>
                </div>
                <div>
                  <span>ack 音量</span>
                  <strong>{backendAckLevelLabel}</strong>
                </div>
                <div>
                  <span>拒收原因</span>
                  <strong>{micDiagnostics.lastRejectReason || '無'}</strong>
                </div>
                <div>
                  <span>後端音訊</span>
                  <strong>{formatRelativeSeconds(autoFollow.lastAudioAt)}</strong>
                </div>
                <div>
                  <span>後端音量</span>
                  <strong>{backendLevelLabel}</strong>
                </div>
                <div>
                  <span>觸發門檻</span>
                  <strong>{autoFollowTriggerThreshold.toFixed(3)}</strong>
                </div>
                <div>
                  <span>最近觸發</span>
                  <strong>{formatRelativeSeconds(autoFollow.lastOnsetAt)}</strong>
                </div>
                <div>
                  <span>辨識狀態</span>
                  <strong>{transcriptionStatusLabel}</strong>
                </div>
                <div>
                  <span>最近換格依據</span>
                  <strong>{{ audio: '錄音音訊確認', onset: '起音預推', opening: '短開頭觸發（待核對）', transcript: '文字確認', correction: '跳詞校正', silence: '靜默清除台詞' }[autoFollow.lastDecision?.source] || '尚未換格'}</strong>
                </div>
                <div>
                  <span>辨識結果抵達</span>
                  <strong>{formatRelativeSeconds(autoFollow.lastTranscriptReceivedAt)}</strong>
                </div>
                {[
                  ['辨識落後音訊約', autoFollow.lastTranscriptAudioLagMs],
                  ['文字定位耗時', autoFollow.lastAlignmentMs],
                  ['起音偵測耗時', autoFollow.lastDecision?.onsetDetectionMs],
                  ['觀眾顯示回報往返', autoFollow.lastDecision?.displayAckMs?.viewer],
                  ['投影顯示回報往返', autoFollow.lastDecision?.displayAckMs?.projector],
                  ['提詞顯示回報往返', autoFollow.lastDecision?.displayAckMs?.prompter],
                ].map(([label, value]) => (
                  <div key={label}>
                    <span>{label}</span>
                    <strong>{Number.isFinite(value) ? `${Math.round(value)} ms` : '尚無資料'}</strong>
                  </div>
                ))}
              </div>
            )}
          </ControlStatusDetails>
        </div>
      </section>

      <aside className={`preview-sidebar ${rightPanelCollapsed ? 'collapsed' : ''}`}>
        <div className="preview-sidebar-toggle-row">
          <button
            type="button"
            className="subtle-button"
            onClick={() => setRightPanelCollapsed((prev) => !prev)}
          >
            {rightPanelCollapsed ? '展開預覽' : '收合預覽'}
          </button>
        </div>

        {!rightPanelCollapsed && (
          <div className="preview-sidebar-scroll">
            <div className="projector-preview-header">
              <label>輸出預覽</label>

            </div>
            <div
              className={`projector-status-panel projector-status-${projectorStatusLevel}`}
            >
              <div className="projector-status-row">
                <strong>投影端狀態</strong>
                <span className="projector-status-badge">
                  {projectorStatusBadgeLabel}
                </span>
              </div>
              <div className="projector-status-message">{projectorStatusMessage}</div>
              {projectorStatusUpdatedAtLabel && (
                <div className="projector-status-time">
                  最後更新：{projectorStatusUpdatedAtLabel}
                </div>
              )}
            </div>
            <div
              className={`viewer-preview-box ${
                displayEnabled ? '' : 'viewer-muted'
              } ${
                !isLiveOutput && currentLineIsDirection ? 'viewer-direction' : ''
              } ${
                !isLiveOutput && currentLineMusicVisible ? 'viewer-music-preview' : ''
              }`}
              style={projectorPreviewStyle}
            >
              <div className="viewer-preview-stage">
                {previewOutput ? <ControlOutputPreview payload={previewOutput} scope={`${sessionId}:${selectedCellId}`} /> : <div
                  className="viewer-preview-text"
                  style={previewRoleColor ? { color: previewRoleColor } : undefined}
                >
                  {projectorPreviewTexts.length > 0
                    ? projectorPreviewTexts.map((entry) => (
                        <div key={entry.id} className="viewer-preview-language-line">
                          <strong>{entry.text}</strong>
                        </div>
                      ))
                    : '\u00a0'}
                </div>}
              </div>
            </div>
            {!previewIsLive && previewLine?.role && (
              <div
                className="viewer-preview-role"
                style={previewRoleColor ? { color: previewRoleColor } : undefined}
              >
                角色：{previewLine.role}
              </div>
            )}
            {!previewIsLive && previewIsDirection && <small className="input-note">目前為舞台指示，台詞輸出空白。</small>}
            {!previewIsLive && currentLineMusicVisible && (
              <div className="viewer-preview-music">
                {getMusicText(currentLine)}
              </div>
            )}
            {!isLiveOutput && !musicEffectEnabled && (
              <div className="viewer-preview-note">
                目前已關閉「此段有音樂」效果，逐行音樂標記會保留但不顯示。
              </div>
            )}


            <button type="button" className="subtle-button" onClick={() => setActivePanel('projection')}>投影與顯示設定</button>
            {!isLiveOutput && <div className="workspace-next-cue"><span>下一句</span><p>{!stageDirectionsAsDialogue && lines[liveCurrentIndex + 1]?.type === 'direction' ? '舞台指示' : getLineLanguageText(lines[liveCurrentIndex + 1], primaryLanguage.id) || '已到最後一格'}</p></div>}
          </div>
        )}
      </aside>
    </div>
  )
}

export default ControlPage
