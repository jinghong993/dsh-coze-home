import z from '@deepseek-ai/schemastery'
import type { Context } from '@deepseek-ai/cordis'
import { CozeAdapter } from './adapter.ts'
import { registerAuthorization } from './login.ts'
import { DynamicCredentials } from './credentials.ts'
import { PROVIDER } from './host.ts'

export const Config = z.object({})

export function apply(ctx: Context, _config: unknown) {
  const store = new DynamicCredentials(ctx as never)
  const adapter = new CozeAdapter(store)
  ctx.llm.registerAdapter([PROVIDER], adapter)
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
      name: 'coze', description: '扣子账号模型刷新与状态', input: { hint: '[refresh|status]' },
      handler: async ({ rawInput }) => {
        const action = rawInput.trim()
        if (!['', 'refresh', 'status'].includes(action)) {
          return { kind: 'error', text: '用法：/coze [refresh|status]' }
        }
        try {
          if (action === 'status') {
            const credential = await store.read()
            if (!credential) return { kind: 'success', text: '尚未登录扣子，请在授权页面选择扣子中国站账号。' }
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
  ctx.logger.info('[coze-home] DSH 扣子供应商已注册')
}


