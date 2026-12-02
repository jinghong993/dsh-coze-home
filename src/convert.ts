import { LlmError } from '@deepseek-ai/dsh-llm'

interface TextBlock { type: 'text', text: string }
interface ToolCallBlock { type: 'tool-call', id: string, name: string, arguments: string }
interface ContentBlock { type: string, text?: string, id?: string, name?: string, arguments?: string, toolName?: string }
interface MessageLike {
  role: string
  content: readonly ContentBlock[]
  toolCallId?: string
  isError?: boolean
}

function textOf(blocks: readonly ContentBlock[]) {
  return blocks.filter(block => block.type === 'text')
    .map(block => (block as TextBlock).text ?? '').join('')
}

/**
 * Convert the DSH tool schemas into the OpenAI `tools` array.
 * @param tools - the DSH tool schemas.
 * @returns the OpenAI tool declarations.
 */
export function openAiTools(tools?: readonly { name: string, description?: string, parameters?: unknown }[]) {
  if (!tools?.length) return []
  return tools.map(tool => ({
    type: 'function',
    function: {
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      ...(tool.parameters && typeof tool.parameters === 'object'
        ? { parameters: tool.parameters }
        : { parameters: { type: 'object', properties: {} } }),
    },
  }))
}

/**
 * Convert one DSH message into the OpenAI request shape.
 * @param message - the DSH request message.
 * @returns the OpenAI message.
 */
export function openAiMessage(message: MessageLike) {
  if (message.role === 'tool') {
    const blocks = message.content ?? []
    const body = textOf(blocks) || (blocks.length ? JSON.stringify(blocks) : '')
    const text = message.isError === true
      ? (body ? `[Tool Error]\n${body}` : '[Tool Error]')
      : body
    return {
      role: 'tool',
      content: text,
      tool_call_id: String(message.toolCallId ?? ''),
    }
  }
  if (message.role === 'developer') {
    // Tool additions and removals are carried by the request header, so the
    // blocks themselves carry no content for the model.
    const text = textOf(message.content ?? [])
    // An empty developer message would be sent to the upstream as a blank
    // system turn, so it is dropped instead.
    if (!text) return null
    return { role: 'developer', content: text }
  }
  if (message.role === 'assistant') {
    const calls = (message.content ?? []).filter(block => block.type === 'tool-call')
      .map(block => {
        const call = block as ToolCallBlock
        return {
          id: String(call.id ?? ''),
          type: 'function',
          function: {
            name: call.name,
            arguments: typeof call.arguments === 'string' && call.arguments
              ? call.arguments : JSON.stringify(call.arguments ?? {}),
          },
        }
      })
    const text = textOf(message.content ?? [])
    return {
      role: 'assistant',
      content: calls.length > 0 && text === '' ? null : text,
      ...(calls.length ? { tool_calls: calls } : {}),
    }
  }
  const unsupported = (message.content ?? []).some(block =>
    block.type !== 'text' && block.type !== 'reasoning'
    && block.type !== 'tool-addition' && block.type !== 'tool-removal'
  )
  if (unsupported) {
    throw new LlmError('扣子直连当前只支持纯文本消息，不支持图片、文件或工具内容。', 'UNSUPPORTED_CONTENT')
  }
  return { role: message.role, content: textOf(message.content ?? []) }
}

/**
 * Convert the DSH request messages into the OpenAI request shape.
 * @param options - the DSH request options.
 * @returns the OpenAI messages.
 */
export function openAiMessages(options: { system?: string, messages: readonly MessageLike[] }) {
  const messages: { role: string, content?: unknown, tool_calls?: unknown[], tool_call_id?: string }[] = []
  if (options.system) messages.push({ role: 'system', content: options.system })
  for (const message of options.messages) {
    const converted = openAiMessage(message)
    if (converted) messages.push(converted as never)
  }
  if (!messages.length) {
    throw new LlmError('扣子请求需要至少一条消息。', 'INVALID_REQUEST')
  }
  return messages
}
