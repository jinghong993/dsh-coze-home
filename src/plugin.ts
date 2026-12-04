import type { Context } from '@deepseek-ai/cordis'
import { CozeAdapter } from './adapter.ts'
import {
  cancelDeviceLogin, currentDeviceLogin, registerAuthorization, startDeviceLogin,
} from './login.ts'
import { registerConnectorAccount } from './connector-account.ts'
import { DynamicCredentials } from './credentials.ts'
import { PROVIDER } from './host.ts'
import { core } from './core.ts'

// The plugin takes no options, so the schema is written out instead of
// pulling in a validator the host may not expose to the plugin.
export const Config = {
  '~standard': {
    version: 1 as const,
    vendor: 'dsh-coze-home',
    validate: (value: unknown) => ({ value: value as Record<string, never> }),
  },
}

export function apply(ctx: Context, _config: unknown) {
  const store = new DynamicCredentials(ctx as never)
  const adapter = new CozeAdapter(store)
  ctx.llm.registerAdapter([PROVIDER], adapter)
  ctx.effect(() => () => {
    void core.projectChat.clearProjectSessions().catch(() => {})
  })
  const emitModelsUpdated = () => {
    ;(ctx as unknown as { emit(event: string, provider: string): void })
      .emit('llm/models-updated', PROVIDER)
  }
  ctx.llm.registerModelDiscovery(PROVIDER, async (request, signal) => {
    const models = await adapter.refreshModels(signal)
    return [...models].map(([id, model]) => ({
      provider: request.provider ?? PROVIDER, id, name: model.name,
      description: model.description, inputModalities: ['text'] as const,
    }))
  })
  ctx.inject(['authorization'], (authCtx) => {
    registerAuthorization(authCtx.get('authorization') as never, adapter, emitModelsUpdated)
  })

  ctx.inject(['commands'], (commandCtx) => {
    const commands = commandCtx.get('commands') as {
      register(command: {
        name: string, description: string, input?: { hint: string },
        handler: (invocation: { rawInput: string }) => Promise<{ kind: string, text: string }>,
      }): void
    } | undefined
    commands?.register({
      name: 'coze', description: '扣子账号登录、退出与模型刷新', input: { hint: '[login|logout|refresh|status]' },
      handler: async ({ rawInput }) => {
        const action = rawInput.trim()
        if (!['', 'login', 'logout', 'refresh', 'status'].includes(action)) {
          return { kind: 'error', text: '用法：/coze [login|logout|refresh|status]' }
        }
        try {
          if (action === 'login') {
            const running = currentDeviceLogin()
            if (running) {
              return {
                kind: 'success',
                text: `扣子授权正在进行，请在扣子官方页面确认：${running.url}`,
              }
            }
            const session = await startDeviceLogin(store, adapter, emitModelsUpdated)
            return {
              kind: 'success',
              text: `请在扣子官方页面确认授权：${session.url}\n`
                + '确认后模型目录会自动刷新，也可以执行 /coze status 查看状态。',
            }
          }
          if (action === 'logout') {
            cancelDeviceLogin()
            if (store.clear) await store.clear()
            void core.projectChat.clearProjectSessions().catch(() => {})
            adapter.clearCatalog()
            emitModelsUpdated()
            return { kind: 'success', text: '已退出扣子账号，本机保存的登录凭据已删除。' }
          }
          if (action === 'status') {
            const running = currentDeviceLogin()
            if (running) {
              return {
                kind: 'success',
                text: `扣子授权正在进行，请在扣子官方页面确认：${running.url}`,
              }
            }
            const credential = await store.read()
            if (!credential) {
              return { kind: 'success', text: '尚未登录扣子，执行 /coze login 登录。' }
            }
            return { kind: 'success', text: '扣子已登录，可以使用模型选择器中的扣子直连模型。' }
          }
          const models = await adapter.refreshModels()
          emitModelsUpdated()
          return { kind: 'success', text: `扣子模型已刷新，共 ${models.size} 个可用模型。` }
        } catch (error) {
          return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
        }
      },
    })
  })
  ctx.inject(['connectorAccounts'], (accountCtx) => {
    const disposer = registerConnectorAccount(
      accountCtx.get('connectorAccounts') as never,
      store,
      adapter,
      emitModelsUpdated,
    )
    if (disposer) accountCtx.effect(() => disposer)
  })
  ctx.logger.info('[coze-home] DSH 扣子供应商已注册')
}
