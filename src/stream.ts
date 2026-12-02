import { core } from './core.ts'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { sseEvents } from './sse.ts'
import * as llm from '@deepseek-ai/dsh-llm'

const ids = llm as unknown as {
  ToolCallId?: (id: string) => never
  CallId?: (id: string) => never
}
const toolCallId = ids.ToolCallId ?? ids.CallId!

export function llmFailureCode(status: number) {
  if (status === 401) return 'ACCOUNT_SIGN_IN_REQUIRED'
  if (status === 403) return 'AUTH'
  if (status === 429) return 'ACCOUNT_QUOTA'
  if (status === 499) return 'ABORTED'
  if (status === 504) return 'TIMEOUT'
  if (status === 400 || status === 409 || status === 413) return 'INVALID_REQUEST'
  return 'SERVER'
}

/**
 * Allocate the next block index. Every block of one turn shares the counter so
 * the indices stay unique and monotonic.
 * @returns the next free block index.
 */
export function createIndexAllocator(start = 0) {
  let next = start
  return () => next++
}

export class DeltaBlocks {
  private kind: 'text' | 'reasoning' | undefined
  private currentText = ''
  private currentIndex = 0
  hasContent = false
  private allocate: () => number

  constructor(allocate: () => number = createIndexAllocator()) {
    this.allocate = allocate
  }

  private emit(content: string, kind: 'text' | 'reasoning'): StreamChunk[] {
    const result: StreamChunk[] = []
    if (this.kind === undefined) {
      this.kind = kind
      this.currentText = ''
      this.currentIndex = this.allocate()
      result.push({ type: 'block-start', index: this.currentIndex, blockType: kind })
    }
    if (this.kind !== kind) {
      if (this.kind) result.push(this.end(this.kind))
      this.kind = kind
      this.currentText = ''
      this.currentIndex = this.allocate()
      result.push({ type: 'block-start', index: this.currentIndex, blockType: kind })
    }
    this.hasContent = true
    this.currentText += content
    result.push({
      type: kind === 'text' ? 'text-delta' : 'reasoning-delta',
      index: this.currentIndex, text: content,
    })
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
      type: 'block-end', index: this.currentIndex,
      block: { type: kind, text: this.currentText },
    } as StreamChunk
  }
}

// The upstream sends tool calls split over several deltas, so they are tracked
// by their index until the turn ends.
export class ToolCallBlocks {
  private calls = new Map<number, { id: string, name: string, arguments: string, blockIndex: number }>()
  hasToolCalls = false
  private allocate: () => number

  constructor(allocate: () => number = createIndexAllocator()) {
    this.allocate = allocate
  }

  /**
   * Accept the tool call deltas of one chunk.
   * @param deltas - the upstream `delta.tool_calls` array.
   * @returns the DSH block events.
   */
  push(deltas: readonly { index?: number, id?: string, type?: string, function?: { name?: string, arguments?: string } }[]) {
    const result: StreamChunk[] = []
    for (const delta of deltas ?? []) {
      const key = Number.isInteger(delta?.index) ? (delta.index as number) : this.calls.size
      const known = this.calls.get(key)
      const call = known ?? { id: '', name: '', arguments: '', blockIndex: this.allocate() }
      if (typeof delta.id === 'string' && delta.id) call.id = delta.id
      if (typeof delta.function?.name === 'string') call.name += delta.function.name
      if (typeof delta.function?.arguments === 'string') call.arguments += delta.function.arguments
      // The branded validator rejects an empty id, so a fallback is used while
      // the upstream has not sent one yet.
      const callId = call.id || `call_${key}`
      // The block is opened once; later deltas of the same call only extend it.
      if (!known) {
        result.push({
          type: 'block-start', index: call.blockIndex, blockType: 'tool-call',
        })
      }
      result.push({
        type: 'tool-call-delta',
        index: call.blockIndex,
        id: toolCallId(callId),
        ...call.name ? { name: call.name } : {},
        argumentsDelta: delta.function?.arguments ?? '',
      })
      this.calls.set(key, call)
      this.hasToolCalls = true
    }
    return result
  }

  /**
   * Close every open tool call block.
   * @returns the DSH block events.
   */
  finish() {
    const result: StreamChunk[] = []
    for (const call of this.calls.values()) {
      result.push({
        type: 'block-end',
        index: call.blockIndex,
        block: {
          type: 'tool-call',
          id: toolCallId(call.id || `call_${call.blockIndex}`),
          name: call.name,
          arguments: call.arguments || '{}',
        },
      })
    }
    this.calls.clear()
    return result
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
  const allocate = createIndexAllocator()
  const blocks = new DeltaBlocks(allocate)
  const tools = new ToolCallBlocks(allocate)
  let usage: { inputTokens: number, outputTokens: number, totalTokens: number } | undefined
  for await (const event of sseEvents(response.body)) {
    if (event.error) {
      const message = event.error.message || '扣子请求失败。'
      yield* blocks.finish()
      yield* tools.finish()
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
    const delta = event.choices?.[0]?.delta || {}
    if (delta.content || delta.reasoning_content) {
      yield* blocks.push(delta)
    }
    if (delta.tool_calls?.length) {
      yield* blocks.finish()
      yield* tools.push(delta.tool_calls)
    }
    if (event.usage) {
      usage = {
        inputTokens: Number(event.usage.prompt_tokens ?? event.usage.input_tokens ?? 0) || 0,
        outputTokens: Number(event.usage.completion_tokens ?? event.usage.output_tokens ?? 0) || 0,
        totalTokens: Number(event.usage.total_tokens ?? event.usage.totalTokens ?? 0) || 0,
      }
    }
  }
  yield* blocks.finish()
  yield* tools.finish()
  if (usage) yield { type: 'usage', usage }
  if (!blocks.hasContent && !tools.hasToolCalls) {
    throw new LlmError(`扣子模型 ${model} 返回了空回复。`, 'EMPTY_RESPONSE')
  }
  yield { type: 'finish', reason: { kind: tools.hasToolCalls ? 'tool-calls' : 'stop' } }
}
