import {
  ID, BASE_DEFAULT_SETTINGS, buildSettingsSchema, formatAmount, formatMoney, parseScale12,
  normalizeCnCookie, parseAlertTargets, parseRechargeAmount, matchIntent, normalizeRechargeAmount,
  fetchCnBalance, fetchConsoleBalance, fetchApiBalance, fetchDeepSeekBalance, fetchMoonshotBalance, fetchOpenRouterBalance,
  fetchCustomBalance, fetchProviderBalance, detectIntent, buildProviderDefs, providerDefs, renderTemplate,
} from './lib/providers.mjs'
import { createSetup } from './lib/runtime.mjs'

const MODULE_NAME = '多平台余额助手'
const DEFAULT_SETTINGS = { ...BASE_DEFAULT_SETTINGS }
const SETTINGS_SCHEMA = buildSettingsSchema({ dynamicQr: false })

export {
  formatAmount, formatMoney, parseScale12, normalizeCnCookie, parseAlertTargets, parseRechargeAmount,
  matchIntent, normalizeRechargeAmount, fetchCnBalance, fetchConsoleBalance, fetchApiBalance, fetchDeepSeekBalance,
  fetchMoonshotBalance, fetchOpenRouterBalance, fetchCustomBalance, fetchProviderBalance, detectIntent,
  buildProviderDefs, providerDefs, renderTemplate,
}
export { ID, DEFAULT_SETTINGS, BASE_DEFAULT_SETTINGS, buildSettingsSchema }

export default {
  id: ID,
  name: MODULE_NAME,
  version: '1.3.0',
  api: 1,
  description: '多平台余额查询：硅基流动国内/国际站、DeepSeek、Kimi/Moonshot、OpenRouter 和自定义平台；任意已配置平台低于阈值自动发收款码求充值；被要求充值时发收款码；到账后道谢；每个聊天每天最多主动触发 3 次。',
  defaults: DEFAULT_SETTINGS,
  settings: SETTINGS_SCHEMA,
  setup(api) {
    return createSetup(api, { defaults: DEFAULT_SETTINGS })
  },
}
