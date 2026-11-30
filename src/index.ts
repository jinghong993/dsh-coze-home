import { initPeerResolution } from './bootstrap.ts'
initPeerResolution()
const plugin = await import('./plugin.ts')
export const name = 'coze-home'
export const inject = ['llm']
export const Config = plugin.Config
export const apply = plugin.apply
