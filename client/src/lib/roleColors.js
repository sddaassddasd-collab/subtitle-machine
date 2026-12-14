// Lightness at 30° intervals from red back to red. Yellow and cyan look
// brighter on black than blue at the same HSL lightness.
const roleLightness = [69, 63, 51, 54, 57, 56, 55, 67, 71, 70, 68, 68, 69]

function automaticHsl(role) {
  let hash = 0
  for (let index = 0; index < role.length; index += 1) {
    hash = (hash * 31 + role.charCodeAt(index)) % 360
  }
  // Keep blue-violet roles readable on the black subtitle background.
  const hue = hash >= 235 && hash <= 305 ? 165 + Math.round((hash - 235) / 2) : hash
  const sector = Math.floor(hue / 30)
  const start = roleLightness[sector]
  const lightness = Math.round(start + (roleLightness[sector + 1] - start) * (hue % 30) / 30)
  return {hue, lightness}
}

export function normalizeHex(value) {
  if (typeof value !== 'string') return ''
  const match = /^#?([\da-f]{6})$/i.exec(value.trim())
  return match ? '#' + match[1].toUpperCase() : ''
}

export function roleToColor(role, custom) {
  if (!role) return ''
  const color = normalizeHex(custom)
  if (color) return color
  const {hue, lightness} = automaticHsl(role)
  return `hsl(${hue}deg 45% ${lightness}%)`
}

function toHex(channels) {
  return '#' + channels.map(c => Math.round(c).toString(16).padStart(2, '0')).join('').toUpperCase()
}

export function automaticRoleHex(role) {
  const {hue, lightness} = automaticHsl(role)
  const l = lightness / 100
  const amplitude = 0.45 * Math.min(l, 1 - l)
  return toHex([0, 8, 4].map(offset => {
    const k = (offset + hue / 30) % 12
    return 255 * (l - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1)))
  }))
}

function channels(hex) {
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
}

export function blackContrast(hex) {
  const [r, g, b] = channels(hex).map(value => {
    const c = value / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 1 + 20 * (0.2126 * r + 0.7152 * g + 0.0722 * b)
}

// Always mix from the selected color, so dragging back from black or white
// restores the original hue without accumulating rounding errors.
export function adjustBrightness(hex, amount) {
  const target = amount > 0 ? 255 : 0
  return toHex(channels(hex).map(c => c + (target - c) * Math.abs(amount) / 100))
}
