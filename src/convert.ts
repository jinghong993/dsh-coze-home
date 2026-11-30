
import { LlmError } from '@deepseek-ai/dsh-llm'

interface TextBlock { type: 'text', text: string }
interface ContentBlock { type: string, text?: string }
interface MessageLike { role: string, content: readonly ContentBlock[] }

export function openAiMessages(options: { system?: string, messages: readonly MessageLike[] }) {
  const messages: { role: string, content: string }[] = []
  if (options.system) messages.push({ role: 'system', content: options.system })
  for (const message of options.messages) {
    if (message.role === 'tool') {
      throw new LlmError('扣子直连当前只支持纯文本消息，不支持图片、文件或工具内容。', 'UNSUPPORTED_CONTENT')
    }
    if (message.content.some(block => block.type !== 'text' && block.type !== 'reasoning')) {
      throw new LlmError('扣子直连当前只支持纯文本消息，不支持图片、文件或工具内容。', 'UNSUPPORTED_CONTENT')
    }
    const content = message.content.filter(block => block.type === 'text')
      .map(block => (block as TextBlock).text).join('')
    if (message.role === 'system' || message.role === 'developer') {
      messages.push({ role: message.role, content })
    }
    else if (message.role === 'assistant' || message.role === 'user') messages.push({ role: message.role, content })
    else if (content) throw new LlmError('扣子请求需要以一条用户消息结尾。', 'INVALID_REQUEST')
  }
  if (!messages.length || messages.at(-1)?.role !== 'user') {
    throw new LlmError('扣子请求需要以一条用户消息结尾。', 'INVALID_REQUEST')
  }
  return messages
}

