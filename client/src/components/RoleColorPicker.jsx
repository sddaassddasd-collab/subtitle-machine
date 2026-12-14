import {useEffect, useId, useRef, useState} from 'react'
import {adjustBrightness, automaticRoleHex, blackContrast, normalizeHex, roleToColor} from '../lib/roleColors'
import './RoleColorPicker.css'

const swatches = [
  ['玫瑰', '#D88B99'], ['珊瑚', '#DF9785'], ['陶土', '#CC9973'], ['琥珀', '#D8A45F'], ['暖砂', '#D1B880'], ['麥黃', '#C9C379'],
  ['橄欖', '#ACB86D'], ['嫩芽', '#94C379'], ['鼠尾草', '#8DBB96'], ['薄荷', '#73C6A4'], ['青瓷', '#68BBB3'], ['湖水', '#73BACA'],
  ['霧藍', '#87B4D7'], ['矢車菊', '#8BA4E0'], ['紫藤', '#A59ADB'], ['丁香', '#BC94CE'], ['藕紫', '#CB8FBA'], ['灰粉', '#D491AE'],
  ['杏仁', '#E5CDB7'], ['淺綠', '#B9D8BE'], ['冰藍', '#B8D7E7'], ['淡紫', '#D2C6E4'], ['銀灰', '#B6BDCA'], ['柔白', '#E0E2E6'],
]

export default function RoleColorPicker({role, color, enabled, onSave}) {
  const [open, setOpen] = useState(false)
  const custom = normalizeHex(color)
  return <>
    <button type="button" className="role-color-trigger" aria-haspopup="dialog"
      aria-label={`設定「${role}」的字幕顏色`} title={custom || '自動配色'}
      style={{backgroundColor: roleToColor(role, custom)}} onClick={() => setOpen(true)} />
    {open && <ColorEditor role={role} custom={custom} enabled={enabled} onSave={onSave} onClose={() => setOpen(false)} />}
  </>
}

function ColorEditor({role, custom, enabled, onSave, onClose}) {
  const dialog = useRef(null)
  const title = useId()
  const automatic = automaticRoleHex(role)
  const [input, setInput] = useState(custom || automatic)
  const [brightness, setBrightness] = useState(0)
  const [isAuto, setAuto] = useState(!custom)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const base = normalizeHex(input)
  const preview = base && adjustBrightness(base, brightness)
  const dark = preview && blackContrast(preview) < 4.5

  useEffect(() => {
    dialog.current.showModal()
  }, [])

  function select(value, auto = false) {
    setInput(value)
    setBrightness(0)
    setAuto(auto)
    setError('')
  }

  async function save(event) {
    event.preventDefault()
    if (!preview || saving) return
    setSaving(true)
    try {
      await onSave(role, isAuto ? null : preview)
      onClose()
    } catch (err) {
      setError(err.message || '儲存失敗，請重試')
      setSaving(false)
    }
  }

  return <dialog ref={dialog} className="role-color-editor" aria-labelledby={title}
    onCancel={event => { if (saving) event.preventDefault() }} onClose={onClose}>
    <form onSubmit={save}>
      <header>
        <h3 id={title}>{role} · 字幕顏色</h3>
        <span>{isAuto ? '自動配色' : '自訂配色'}</span>
      </header>
      <div className="role-color-preview" style={{color: preview || '#E0E2E6'}}>
        {role}：我們在這裡相遇。
      </div>
      <div className="role-swatches" role="group" aria-label="預設色票">
        {swatches.map(([name, hex]) => <button type="button" key={hex}
          style={{backgroundColor: hex}} aria-pressed={!isAuto && preview === hex}
          title={`${name} ${hex}`} aria-label={name} onClick={() => select(hex)}>
          {!isAuto && preview === hex && '✓'}
        </button>)}
      </div>
      <div className="role-color-fields">
        <input aria-label="自訂顏色" type="color" value={preview || automatic}
          onChange={event => select(event.target.value.toUpperCase())} />
        <label>HEX
          <input type="text" value={brightness ? preview : input} spellCheck={false}
            aria-invalid={!base} placeholder="#D88B99" onChange={event => select(event.target.value)} />
        </label>
      </div>
      <label className="role-brightness">明暗
        <input type="range" min="-100" max="100" disabled={!base} value={brightness}
          onChange={event => {setBrightness(Number(event.target.value)); setAuto(false)}} />
        <output>{brightness > 0 ? '+' : ''}{brightness}%</output>
      </label>
      <div className="role-color-note" aria-live="polite">
        {error ? <strong>{error}</strong> : !base ? <strong>請輸入六位 HEX 色碼，例如 #D88B99。</strong>
          : dark ? <strong>這個顏色在黑底上太暗，建議調亮。</strong>
          : enabled ? '套用後，所有場次的觀眾與投影字幕會同步更新。' : '已關閉「顏色分辨角色」，開啟後才會顯示所選顏色。'}
      </div>
      <footer>
        <button type="button" className="role-reset" onClick={() => select(automatic, true)}>恢復自動配色</button>
        <button type="button" className="subtle-button" disabled={saving} onClick={onClose}>取消</button>
        <button type="submit" disabled={!preview || saving}>{saving ? '儲存中…' : '套用'}</button>
      </footer>
    </form>
  </dialog>
}
