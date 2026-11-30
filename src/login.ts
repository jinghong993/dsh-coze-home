import { core } from './core.ts'
import { CozeAdapter } from './adapter.ts'

interface AuthorizationSession {
  signal: AbortSignal
  notify(notice: { message: string, url?: string, code?: string }): void
  commit(record: { kind: 'grant', payload: unknown }): Promise<void>
}

export function registerAuthorization(
  service: { registerFlow(flow: {
    key: string, label: string,
    methods: { id: string, label: string }[], run(session: AuthorizationSession): Promise<void>,
  }): void } | undefined,
  adapter: CozeAdapter,
  onModelsUpdated: () => void,
) {
  service?.registerFlow({
    key: 'coze-home/oauth', label: '扣子中国站账号',
    methods: [{ id: 'oauth', label: '扣子账号（浏览器登录）' }],
    async run(session) {
      const grant = await core.auth.authorize(undefined, { signal: session.signal })
      session.notify({ message: '请在扣子官方页面确认 Coze CLI 授权。', url: grant.url })
      const credential = await grant.callback(undefined, { signal: session.signal })
      if (credential.type !== 'success') throw new Error('扣子授权没有完成。')
      await session.commit({ kind: 'grant', payload: credential })
      adapter.clearCatalog()
      try {
        await adapter.refreshModels()
        onModelsUpdated()
      } catch {}
    },
  })
}

