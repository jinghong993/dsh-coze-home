import assert from 'node:assert/strict'
import test from 'node:test'
import { DeltaBlocks, toStream } from '../src/stream.ts'
import { openAiMessages } from '../src/convert.ts'
import { sseEvents } from '../src/sse.ts'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmError } from '@deepseek-ai/dsh-llm'
import { CozeAdapter } from '../src/adapter.ts'
import { core } from '../src/core.ts'

test('DSH text messages preserve system instructions and history', () => {
  const messages = openAiMessages({ messages: [
    { role: 'system', content: [{ type: 'text', text: '系统提示' }] },
    { role: 'developer', content: [{ type: 'text', text: '开发约束' }] },
    { role: 'user', content: [{ type: 'text', text: '问题' }] },
    { role: 'assistant', content: [{ type: 'reasoning', text: '内部过程' }, { type: 'text', text: '回答' }] },
    { role: 'user', content: [{ type: 'text', text: '追问' }] },
  ] })
  assert.deepEqual(messages, [
    { role: 'system', content: '系统提示' }, { role: 'developer', content: '开发约束' },
    { role: 'user', content: '问题' },
    { role: 'assistant', content: '回答' }, { role: 'user', content: '追问' },
  ])
})

test('text and reasoning each form complete DSH blocks', () => {
  const blocks = new DeltaBlocks()
  const events = [...blocks.push({ reasoning_content: '分析' }), ...blocks.push({ content: '回复' }),
    ...blocks.push({ content: '完成' }), ...blocks.finish()]
  assert.deepEqual(events.map(event => event.type), [
    'block-start', 'reasoning-delta', 'block-end', 'block-start', 'text-delta', 'text-delta', 'block-end',
  ])
  assert.deepEqual(events[6], { type: 'block-end', index: 1, block: { type: 'text', text: '回复完成' } })
})

test('Coze SSE becomes visible DSH reply text', async () => {
  const response = new Response('data: {"choices":[{"delta":{"reasoning_content":"思考"}}]}\n\n'
    + 'data: {"choices":[{"delta":{"content":"已连通"}}]}\n\n' + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } })
  const chunks = []
  for await (const chunk of toStream(response, 'test-model')) chunks.push(chunk)
  assert.ok(chunks.some(chunk => chunk.type === 'text-delta' && (chunk as any).text === '已连通'))
  assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'stop' } })
})

test('Coze quota failure is not converted to an empty successful reply', async () => {
  const response = Response.json({ error: { message: '当前扣子账号的模型额度不足，请充值或改用有额度的账号。', code: 429 } }, { status: 429 })
  await assert.rejects(async () => { for await (const _chunk of toStream(response, 'test-model')) {} }, (error: any) => {
    assert.equal(error.code, 'ACCOUNT_QUOTA')
    assert.match(error.message, /模型额度不足/)
    return true
  })
})

test('SSE boundaries and a split final event are read correctly', async () => {
  const response = new Response('data: {"value":1}\r\n\r\ndata: {"value":2}')
  const events = []
  for await (const event of sseEvents(response.body!)) events.push(event)
  assert.deepEqual(events, [{ value: 1 }, { value: 2 }])
})

test('alternating reasoning and text blocks never reuse old text', () => {
  const blocks = new DeltaBlocks()
  const events = [
    ...blocks.push({ reasoning_content: 'R1' }),
    ...blocks.push({ content: 'T1' }),
    ...blocks.push({ reasoning_content: 'R2' }),
    ...blocks.finish(),
  ]
  const ends = events.filter(event => event.type === 'block-end') as Array<{
    block: { type: string, text: string }
  }>
  assert.deepEqual(ends.map(event => event.block), [
    { type: 'reasoning', text: 'R1' },
    { type: 'text', text: 'T1' },
    { type: 'reasoning', text: 'R2' },
  ])
})

test('one delta carrying both fields keeps reasoning and text', () => {
  const blocks = new DeltaBlocks()
  const events = blocks.push({ reasoning_content: '思考', content: '答案' })
  assert.deepEqual(events.map(event => event.type), [
    'block-start', 'reasoning-delta', 'block-end', 'block-start', 'text-delta',
  ])
})

test('non-text content is rejected explicitly', () => {
  assert.throws(() => openAiMessages({ messages: [
    { role: 'user', content: [{ type: 'image' }, { type: 'text', text: '看图' }] },
  ] }), { code: 'UNSUPPORTED_CONTENT' })
})

const signedInStore = {
  async read() {
    return { access: 'access', refresh: 'refresh', expires: Date.now() + 60_000, clientId: 'client' }
  },
  async write() {},
}
const textOptions = {
  provider: 'coze-home', model: 'glm-5.3-flash',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
}

test('adapter preserves quota, empty response and sign-in failures', async () => {
  const quota = new CozeAdapter(signedInStore, {
    catalog: async () => new Map(),
    reply: async () => Response.json({ error: { message: '额度不足，请充值', code: 429 } }, { status: 429 }),
  })
  await assert.rejects(collect(quota.stream(textOptions as never)), { code: 'ACCOUNT_QUOTA' })

  const empty = new CozeAdapter(signedInStore, {
    catalog: async () => new Map(),
    reply: async () => new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }),
  })
  await assert.rejects(collect(empty.stream(textOptions as never)), { code: 'EMPTY_RESPONSE' })

  const signedOut = new CozeAdapter({
    async read() { return undefined },
    async write() {},
  }, { catalog: async () => new Map(), reply: async () => Response.json({}) })
  await assert.rejects(collect(signedOut.stream(textOptions as never)), { code: 'ACCOUNT_SIGN_IN_REQUIRED' })
})

test('adapter maps abort and unknown errors without NaN status', async () => {
  const controller = new AbortController()
  controller.abort()
  const aborted = new CozeAdapter(signedInStore, {
    catalog: async () => new Map(),
    reply: async () => { throw Object.assign(new Error('stop'), { name: 'AbortError' }) },
  })
  await assert.rejects(collect(aborted.stream({ ...textOptions, signal: controller.signal } as never)), {
    code: 'ABORTED',
  })
  const adapter = new CozeAdapter(signedInStore)
  const unknown = adapter.fail(Object.assign(new Error('broken'), { status: 'not-a-number' }))
  assert.equal(unknown.code, 'SERVER')
  assert.notEqual(Number.isNaN((unknown as { status?: number }).status), true)
  const existing = new LlmError('keep me', 'ACCOUNT_QUOTA')
  assert.equal(adapter.fail(existing), existing)
})

test('catalog cache is unavailable after credentials disappear', async () => {
  let credential: Record<string, unknown> | undefined = {
    access: 'access', refresh: 'refresh', expires: Date.now() + 60_000, clientId: 'client',
  }
  let calls = 0
  const adapter = new CozeAdapter({
    async read() { return credential as never },
    async write() {},
  }, {
    catalog: async () => {
      calls += 1
      return new Map([['m', { name: 'Model', modalities: { input: ['text'] } }]])
    },
    reply: async () => Response.json({}),
  })
  await Promise.all([adapter.refreshModels(), adapter.refreshModels()])
  assert.equal(calls, 1)
  credential = undefined
  await assert.rejects(adapter.listModels(), { code: 'ACCOUNT_SIGN_IN_REQUIRED' })
})

test('listModels forwards the channel description to the selector', async () => {
  const adapter = new CozeAdapter(signedInStore, {
    catalog: async () => new Map([
      ['native', { name: 'Native', description: '原生工具调用通道', modalities: { input: ['text'] } }],
      ['bridge', { name: 'Bridge', modalities: { input: ['text'] } }],
    ]),
    reply: async () => Response.json({}),
  })
  const models = await adapter.listModels()
  assert.equal(models.find(model => model.id === 'native')?.description, '原生工具调用通道')
  assert.equal(models.find(model => model.id === 'bridge')?.description, undefined)
})

test('inline 499 finishes as aborted with its status', async () => {
  const chunks = []
  const response = new Response(
    'data: {"error":{"code":499,"message":"请求已取消。"}}\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  )
  for await (const chunk of toStream(response, 'model')) chunks.push(chunk)
  assert.deepEqual(chunks.at(-1), {
    type: 'finish',
    reason: {
      kind: 'aborted',
      failure: { code: 'ABORTED', message: '请求已取消。', status: 499 },
    },
  })
})

test('403, 504 and a trailing non-user message map to AUTH, TIMEOUT and INVALID_REQUEST', () => {
  const adapter = new CozeAdapter(signedInStore)
  assert.equal(adapter.fail(Object.assign(new Error('forbidden'), { status: 403 })).code, 'AUTH')
  assert.equal(adapter.fail(Object.assign(new Error('timeout'), { status: 504 })).code, 'TIMEOUT')
  assert.throws(() => core.home.messagesOf({ model: 'm', messages: [
    { role: 'user', content: [{ type: 'text', text: '问题' }] },
    { role: 'assistant', content: [{ type: 'text', text: '回答' }] },
  ] }), { status: 400 })
  assert.equal(adapter.fail(Object.assign(new Error('bad'), { status: 400 })).code, 'INVALID_REQUEST')
})

test('resolveModel accepts the upstream ID of a merged native alias and satisfies DSH runtime validation', async () => {
  const previousAliases = new Map(core.models.modelAliases)
  let currentCatalog = new Map([
    ['seed-2.1-turbo-paid', {
      name: 'Doubao-Seed-2.1-turbo',
      description: '原生工具调用通道',
      modalities: { input: ['text' as const] },
    }],
    ['cn-a', {
      name: '视觉一号',
      description: '原生工具调用通道',
      modalities: { input: ['text' as const] },
    }],
  ])
  const adapter = new CozeAdapter(signedInStore, {
    catalog: async () => currentCatalog,
    reply: async () => Response.json({}),
  })
  const ctx = new Context()
  const fibers = []
  try {
    core.models.modelAliases.clear()
    core.models.modelAliases.set('seed-2.1-turbo-paid', 'doubao-seed-2-1-turbo-260628')
    core.models.modelAliases.set('cn-a', 'cn-dup')

    fibers.push(await ctx.plugin(LlmRuntime))
    ctx.llm.registerAdapter(['coze-home'], adapter)
    const turbo = await ctx.llm.resolveModelInfo('coze-home', 'doubao-seed-2-1-turbo-260628')
    assert.equal(turbo.provider, 'coze-home')
    assert.equal(turbo.id, 'doubao-seed-2-1-turbo-260628')
    assert.equal(turbo.name, 'Doubao-Seed-2.1-turbo')

    const aliased = await ctx.llm.resolveModelInfo('coze-home', 'cn-dup')
    assert.equal(aliased.id, 'cn-dup')
    assert.equal(aliased.name, '视觉一号')

    const direct = await ctx.llm.resolveModelInfo('coze-home', 'seed-2.1-turbo-paid')
    assert.equal(direct.id, 'seed-2.1-turbo-paid')

    await assert.rejects(
      ctx.llm.resolveModelInfo('coze-home', 'not-available-model'),
      { code: 'UNKNOWN_MODEL' },
    )

    // Once a refresh drops the model and clears aliases, the upstream ID is rejected again.
    core.models.modelAliases.clear()
    currentCatalog = new Map()
    await adapter.refreshModels()
    await assert.rejects(
      ctx.llm.resolveModelInfo('coze-home', 'doubao-seed-2-1-turbo-260628'),
      { code: 'UNKNOWN_MODEL' },
    )
  } finally {
    for (const fiber of fibers.reverse()) await fiber.dispose().catch(() => {})
    core.models.modelAliases.clear()
    for (const [k, v] of previousAliases) core.models.modelAliases.set(k, v)
  }
})

async function collect(events: AsyncIterable<unknown>) {
  for await (const _event of events) {}
}

