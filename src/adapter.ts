import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, ModelModality } from '@deepseek-ai/dsh-llm'
import { core } from './core.ts'
import { TokenProvider, type CredentialStore } from './credentials.ts'
import { openAiMessages, openAiTools } from './convert.ts'
import { llmFailureCode, toStream } from './stream.ts'

type CatalogEntry = { name: string, description?: string, modalities: { input: ModelModality[] } }
type AdapterDependencies = {
  catalog: (access: string, signal?: AbortSignal) => Promise<Map<string, CatalogEntry>>
  reply: (options: {
    access: string, body: {
      model: string, messages: unknown[], stream: boolean,
      tools?: unknown[], tool_choice?: string, parallel_tool_calls?: boolean,
    },
    signal: AbortSignal | undefined,
  }) => Promise<Response>
}

export class CozeAdapter extends LlmAdapter {
  private catalog = new Map<string, CatalogEntry>()
  private tokens: TokenProvider
  private refreshing: Promise<Map<string, CatalogEntry>> | undefined
  private dependencies: AdapterDependencies
  constructor(store: CredentialStore, dependencies: AdapterDependencies = {
    catalog: core.models.directModels,
    reply: core.home.directReply,
  }) {
    super()
    this.tokens = new TokenProvider(store)
    this.dependencies = dependencies
  }
  override providerInfo() { return { id: core.models.MODEL, name: '扣子直连' } }

  async requireToken() {
    try {
      const access = await this.tokens.get()
      if (!access) {
        throw new LlmError('请先使用 /coze login 或在插件页登录扣子中国站账号。', 'ACCOUNT_SIGN_IN_REQUIRED')
      }
      return access
    } catch (error) {
      throw this.fail(error)
    }
  }

  async refreshModels(signal?: AbortSignal) {
    this.refreshing ??= this.loadModels(signal).finally(() => {
      this.refreshing = undefined
    })
    return this.refreshing
  }

  private async loadModels(signal?: AbortSignal) {
    const access = await this.requireToken()
    try {
      this.catalog = await this.dependencies.catalog(access, signal)
    } catch (error) {
      throw this.fail(error, signal)
    }
    return this.catalog
  }

  clearCatalog() {
    this.catalog.clear()
  }

  async listModels(): Promise<readonly LlmModelInfo[]> {
    await this.requireToken()
    if (this.catalog.size === 0) await this.refreshModels()
    return [...this.catalog].map(([id, model]) => ({
      provider: core.models.MODEL, id, name: model.name,
      ...(model.description ? { description: model.description } : {}),
      inputModalities: ['text'],
    }))
  }

  async resolveModel(_provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    await this.requireToken()
    if (this.catalog.size === 0) await this.refreshModels(signal)
    // A native model merged onto a project alias stays indexed by its project
    // ID in the selector, so headless callers passing the raw upstream ID are
    // matched through the reverse alias map while echoing their requested ID.
    const entry = this.catalog.get(model) ?? this.catalog.get(core.models.catalogModelId(model))
    if (!entry) throw new LlmError(`扣子账号不能使用模型 ${model}，请使用 /coze refresh。`, 'UNKNOWN_MODEL')
    return {
      provider: core.models.MODEL, id: model, name: entry.name,
      inputModalities: ['text'], context: { contextWindow: 131072 },
    }
  }

  async * stream(options: GenerateOptions) {
    const model = options.model
    try {
      const tools = openAiTools(options.tools)
      const messages = core.home.messagesOf({
        model,
        messages: openAiMessages(options),
        tools,
        tool_choice: tools.length ? 'auto' : 'none',
        parallel_tool_calls: true,
      })
      const response = await this.dependencies.reply({
        access: await this.requireToken(),
        body: {
          model,
          messages,
          stream: true,
          tools,
          tool_choice: tools.length ? 'auto' : 'none',
          parallel_tool_calls: true,
        },
        signal: options.signal,
      })
      yield* toStream(response, model)
    } catch (error) { throw this.fail(error, options.signal) }
  }

  fail(error: unknown, signal?: AbortSignal): LlmError {
    if (error instanceof LlmError) return error
    const raw = error && typeof error === 'object' ? Reflect.get(error, 'status') : undefined
    const status = typeof raw === 'number' && Number.isFinite(raw) ? raw : 502
    const message = error instanceof Error ? error.message : String(error)
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError') || status === 499) {
      return new LlmError(message || '请求已取消。', 'ABORTED', { cause: error })
    }
    const code = llmFailureCode(status)
    return new LlmError(message, code, { status })
  }
}

