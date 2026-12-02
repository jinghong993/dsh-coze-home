import assert from 'node:assert/strict'
import test from 'node:test'
import { openAiMessage, openAiMessages, openAiTools } from '../src/convert.ts'
import { ToolCallBlocks, toStream } from '../src/stream.ts'

const tools = [{
  name: 'get_weather',
  description: '查询天气',
  parameters: { type: 'object', properties: { city: { type: 'string' } } },
}]

test('the DSH tool schemas become OpenAI tool declarations', () => {
  assert.deepEqual(openAiTools(tools), [{
    type: 'function',
    function: {
      name: 'get_weather',
      description: '查询天气',
      parameters: { type: 'object', properties: { city: { type: 'string' } } },
    },
  }])
  assert.deepEqual(openAiTools(undefined), [])
})

test('a DSH assistant tool call becomes an OpenAI tool call', () => {
  const message = openAiMessage({
    role: 'assistant',
    content: [
      { type: 'text', text: '查一下' },
      { type: 'tool-call', id: 'call_1', name: 'get_weather', arguments: '{"city":"北京"}' },
    ],
  })
  assert.ok(message)
  assert.equal(message!.role, 'assistant')
  assert.equal(message!.content, '查一下')
  const calls = (message as { tool_calls: { id: string, function: { name: string, arguments: string } }[] }).tool_calls
  assert.equal(calls[0].id, 'call_1')
  assert.equal(calls[0].function.name, 'get_weather')
  assert.equal(calls[0].function.arguments, '{"city":"北京"}')
})

test('a DSH tool message becomes an OpenAI tool result', () => {
  const message = openAiMessage({
    role: 'tool',
    toolCallId: 'call_1',
    content: [{ type: 'text', text: '晴 25 度' }],
  })
  assert.ok(message)
  assert.equal(message!.role, 'tool')
  assert.equal(message!.tool_call_id, 'call_1')
  assert.equal(message!.content, '晴 25 度')
})

test('a failed tool result is marked for the model', () => {
  const message = openAiMessage({
    role: 'tool',
    toolCallId: 'call_1',
    isError: true,
    content: [{ type: 'text', text: '超时' }],
  })
  assert.ok(message)
  assert.equal(message!.content, '[Tool Error]\n超时')
})

test('an assistant message without tool calls keeps its text', () => {
  const message = openAiMessage({
    role: 'assistant',
    content: [{ type: 'text', text: '只有正文' }],
  })
  assert.ok(message)
  assert.equal(message!.content, '只有正文')
  assert.equal((message as { tool_calls?: unknown }).tool_calls, undefined)
})

test('a developer message that only carries tool additions is dropped', () => {
  const message = openAiMessage({
    role: 'developer',
    content: [{ type: 'tool-addition', toolName: 'get_weather' }],
  })
  assert.equal(message, null)
  const messages = openAiMessages({
    messages: [
      { role: 'developer', content: [{ type: 'tool-addition', toolName: 'get_weather' }] },
      { role: 'user', content: [{ type: 'text', text: '问题' }] },
    ],
  })
  assert.equal(messages.length, 1)
  assert.equal(messages[0].role, 'user')
})

test('an unsupported content block is refused', () => {
  assert.throws(() => openAiMessages({
    messages: [{ role: 'user', content: [{ type: 'image' }] }],
  }), { code: 'UNSUPPORTED_CONTENT' })
})

test('the tool call blocks close with their name and arguments', () => {
  const blocks = new ToolCallBlocks()
  const events = blocks.push([
    { index: 0, id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"ci' } },
  ])
  events.push(...blocks.push([
    { index: 0, function: { arguments: 'ty":"北京"}' } },
  ]))
  const ends = blocks.finish()
  assert.equal(events[0].type, 'block-start')
  assert.equal(events[0].blockType, 'tool-call')
  assert.equal(ends[0].type, 'block-end')
  const end = ends[0] as { block: { name: string, arguments: string } }
  assert.equal(end.block.name, 'get_weather')
  assert.equal(end.block.arguments, '{"city":"北京"}')
})

test('an upstream tool call stream becomes DSH tool call blocks', async () => {
  const response = new Response(
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_weather","arguments":"{}"}}]}}]}\n\n'
    + 'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n'
    + 'data: {"usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14}}\n\n'
    + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  )
  const chunks = []
  for await (const chunk of toStream(response, 'model')) chunks.push(chunk)
  assert.ok(chunks.some(chunk => chunk.type === 'block-start' && chunk.blockType === 'tool-call'))
  assert.ok(chunks.some(chunk => chunk.type === 'tool-call-delta'))
  const end = chunks.find(chunk => chunk.type === 'block-end') as {
    block: { type: string, name: string, arguments: string }
  }
  assert.equal(end.block.name, 'get_weather')
  const usage = chunks.find(chunk => chunk.type === 'usage') as {
    usage: { inputTokens: number, outputTokens: number, totalTokens: number }
  }
  assert.deepEqual(usage.usage, {
    inputTokens: 10, outputTokens: 4, totalTokens: 14,
  })
  assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'tool-calls' } })
})
