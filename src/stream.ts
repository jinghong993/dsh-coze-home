import { core } from './core.ts'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { sseEvents } from './sse.ts'

export function llmFailureCode(status: number) {
  if (status === 401) return 'ACCOUNT_SIGN_IN_REQUIRED'
  if (status === 403) return 'AUTH'
  if (status === 429) return 'ACCOUNT_QUOTA'
  if (status === 499) return 'ABORTED'
  if (status === 504) return 'TIMEOUT'
  if (status === 400 || status === 409 || status === 413) return 'INVALID_REQUEST'
  return 'SERVER'
}

export class DeltaBlocks {
  index = 0
  private kind: 'text' | 'reasoning' | undefined
  private currentText = ''
  hasContent = false

  private emit(content: string, kind: 'text' | 'reasoning'): StreamChunk[] {
    const result: StreamChunk[] = []
    if (this.kind === undefined) {
      this.kind = kind
      this.currentText = ''
      result.push({ type: 'block-start', index: this.index, blockType: kind })
    }
    if (this.kind !== kind) {
      if (this.kind) result.push(this.end(this.kind))
      this.index += 1
      result.push({ type: 'block-start', index: this.index, blockType: kind })
      this.kind = kind
      this.currentText = ''
    }
    this.hasContent = true
    this.currentText += content
    result.push({ type: kind === 'text' ? 'text-delta' : 'reasoning-delta', index: this.index, text: content })
    return result
  }

  push(delta: { content?: unknown, reasoning_content?: unknown }) {
    const result: StreamChunk[] = []
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
      result.push(...this.emit(delta.reasoning_content, 'reasoning'))
    }
    if (typeof delta.content === 'string' && delta.content) {
      result.push(...this.emit(delta.content, 'text'))
    }
    return result
  }

  finish() {
    if (!this.kind) return []
    const result = [this.end(this.kind)]
    this.kind = undefined
    this.currentText = ''
    return result
  }

  private end(kind: 'text' | 'reasoning') {
    return {
      type: 'block-end', index: this.index,
      block: { type: kind, text: this.currentText },
    } as StreamChunk
  }
}

export async function* toStream(response: Response, model: string): AsyncGenerator<StreamChunk> {
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    const error = payload?.error || {}
    const cause = core.cli.cozeFailure({ code: error.code, message: error.message, status: response.status })
    throw new LlmError(cause.message, llmFailureCode(cause.status) as never, { status: cause.status })
  }
  if (!response.body) throw new LlmError('扣子没有返回可读取的回复。', 'SERVER')
  const blocks = new DeltaBlocks()
  for await (const event of sseEvents(response.body)) {
    if (event.error) {
      const message = event.error.message || '扣子请求失败。'
      yield* blocks.finish()
      const numericStatus = Number(event.error.code)
      const cause = core.cli.cozeFailure({
        code: event.error.code,
        message,
        status: Number.isFinite(numericStatus) && numericStatus >= 400 && numericStatus <= 599
          ? numericStatus : 502,
      })
      const code = llmFailureCode(cause.status)
      yield {
        type: 'finish',
        reason: {
          kind: code === 'ABORTED' ? 'aborted' : 'error',
          failure: { code: code as never, message: cause.message, status: cause.status },
        },
      }
      return
    }
    yield* blocks.push(event.choices?.[0]?.delta || {})
  }
  yield* blocks.finish()
  if (!blocks.hasContent) throw new LlmError(`扣子模型 ${model} 返回了空回复。`, 'EMPTY_RESPONSE')
  yield { type: 'finish', reason: { kind: 'stop' } }
}


