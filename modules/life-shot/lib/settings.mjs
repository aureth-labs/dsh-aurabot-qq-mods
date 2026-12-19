import { oneLine } from './text.mjs'

export const DEFAULT_STYLE = '温馨明亮的二次元日常插画，像她自己用相机在虚拟世界里随手拍下的一刻：构图自然、细节丰富、光线柔和，有生活气。'

export const MODULE_DEFAULTS = Object.freeze({
  enabled: true,
  includeDataOnImage: true,
  keepShots: 12,
  style: DEFAULT_STYLE,
})

const STYLE_MAX = 400

/** 每次现读设置，改完不用重启模块。 */
export function readSettings(api) {
  const s = api.settings() || {}
  const keep = Number(s.keepShots)
  return {
    enabled: s.enabled !== false,
    includeDataOnImage: s.includeDataOnImage !== false,
    keepShots: Number.isFinite(keep) ? Math.min(50, Math.max(1, Math.round(keep))) : MODULE_DEFAULTS.keepShots,
    style: oneLine(s.style, STYLE_MAX) || DEFAULT_STYLE,
  }
}
