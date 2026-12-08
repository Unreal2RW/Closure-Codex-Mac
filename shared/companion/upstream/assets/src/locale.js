// The native window supplies the macOS preference before either webview loads.
const saved = typeof localStorage !== 'undefined' && localStorage.getItem('closure.uiLanguage')
export const english = (saved || globalThis.__closureLocale || 'en') !== 'zh'
export const lang = (zh, en) => english ? en : zh
