import assert from 'node:assert/strict'
import test from 'node:test'
import { BlockAssembler } from '@deepseek-ai/dsh-llm'
import { toStream } from '../src/stream.ts'

function sse(...events: unknown[]) {
  return new Response(
    events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  )
}

test('reasoning, text and one tool call keep unique block indices', async () => {
  const response = sse(
    { choices: [{ delta: { reasoning_content: '思考' } }] },
    { choices: [{ delta: { content: '正文' } }] },
    { choices: [{ delta: { tool_calls: [{
      index: 0, id: 'call_1', type: 'function',
      function: { name: 'get_weather', arguments: '{"city":"北京"}' },
    }] } }] },
  )
  const assembler = new BlockAssembler()
  const chunks = []
  for await (const chunk of toStream(response, 'model')) {
    assembler.push(chunk as never)
    chunks.push(chunk)
  }
  const indices = chunks
    .filter(chunk => ['block-start', 'block-end'].includes(chunk.type))
    .map(chunk => (chunk as { index: number }).index)
  const starts = chunks.filter(chunk => chunk.type === 'block-start')
    .map(chunk => (chunk as { index: number }).index)
  assert.deepEqual(starts, [...new Set(starts)], 'every block needs its own index')
  assert.deepEqual(starts, starts.slice().sort((a, b) => a - b), 'block indices must be monotonic')
  assert.equal(indices.length, starts.length * 2, 'every block is opened and closed once')

  const blocks = assembler.blocks()
  const texts = blocks.filter(block => block.type === 'text').map(block => (block as { text: string }).text)
  const reasons = blocks.filter(block => block.type === 'reasoning').map(block => (block as { text: string }).text)
  const calls = blocks.filter(block => block.type === 'tool-call')
  assert.deepEqual(texts, ['正文'])
  assert.deepEqual(reasons, ['思考'])
  assert.equal(calls.length, 1)
  assert.equal((calls[0] as { name: string }).name, 'get_weather')
  assert.equal((calls[0] as { arguments: string }).arguments, '{"city":"北京"}')
})

test('two interleaved parallel tool calls keep their own indices', async () => {
  const response = sse(
    { choices: [{ delta: { tool_calls: [{
      index: 0, id: 'call_a', type: 'function',
      function: { name: 'get_weather', arguments: '{"ci' },
    }] } }] },
    { choices: [{ delta: { tool_calls: [{
      index: 1, id: 'call_b', type: 'function',
      function: { name: 'get_time', arguments: '{}' },
    }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ty":"北京"}' } }] } }] },
  )
  const assembler = new BlockAssembler()
  const chunks = []
  for await (const chunk of toStream(response, 'model')) {
    assembler.push(chunk as never)
    chunks.push(chunk)
  }
  const starts = chunks.filter(chunk => chunk.type === 'block-start')
    .map(chunk => (chunk as { index: number }).index)
  const ends = chunks.filter(chunk => chunk.type === 'block-end')
    .map(chunk => (chunk as { index: number }).index)
  assert.deepEqual(starts, [0, 1])
  assert.deepEqual(ends, [0, 1])

  const calls = assembler.blocks().filter(block => block.type === 'tool-call')
  assert.equal(calls.length, 2)
  assert.deepEqual(calls.map(call => (call as { name: string }).name), ['get_weather', 'get_time'])
  assert.equal((calls[0] as { arguments: string }).arguments, '{"city":"北京"}')
})

test('one chunk carrying text and tool calls keeps both', async () => {
  const response = sse({
    choices: [{ delta: {
      content: '先说一句',
      tool_calls: [{
        index: 0, id: 'call_1', type: 'function',
        function: { name: 'get_weather', arguments: '{}' },
      }],
    } }],
  })
  const assembler = new BlockAssembler()
  for await (const chunk of toStream(response, 'model')) assembler.push(chunk as never)
  const blocks = assembler.blocks()
  assert.ok(blocks.some(block => block.type === 'text'))
  assert.ok(blocks.some(block => block.type === 'tool-call'))
})

test('an upstream error closes the open tool call blocks', async () => {
  const response = new Response(
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_weather","arguments":"{}"}}]}}]}\n\n'
    + 'data: {"error":{"code":429,"message":"额度不足"}}\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  )
  const chunks = []
  for await (const chunk of toStream(response, 'model')) chunks.push(chunk)
  assert.ok(chunks.some(chunk => chunk.type === 'block-end'))
  const last = chunks.at(-1) as {
    type: string
    reason: { kind: string, failure: { code: string, message: string, status: number } }
  }
  assert.equal(last.type, 'finish')
  assert.equal(last.reason.kind, 'error')
  assert.equal(last.reason.failure.code, 'ACCOUNT_QUOTA')
  assert.equal(last.reason.failure.status, 429)
  assert.match(last.reason.failure.message, /额度不足/)
})
