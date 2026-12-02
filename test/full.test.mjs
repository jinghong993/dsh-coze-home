
import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import CredentialsLocal from '@deepseek-ai/dsh-credentials-local'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import { Service } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as plugin from '../lib/index.js'
import { DynamicCredentials } from '../src/credentials.ts'

test('DSH loads Coze provider and native authorization entry', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-coze-test-'))
  let command
  class FakeCommands extends Service {
    constructor(ctx) { super(ctx, 'commands') }
    register(definition) { command = definition }
  }
  const ctx = new Context()
  const fibers = []
  try {
    fibers.push(await ctx.plugin(LlmRuntime))
    const fiber = await ctx.plugin(plugin)
    fibers.push(fiber)
    fibers.push(await ctx.plugin(CredentialsLocal, { dshHome: home }))
    fibers.push(await ctx.plugin(AuthorizationService))
    fibers.push(await ctx.plugin(FakeCommands))

    assert.deepEqual(ctx.llm.listProviders(), [{ id: 'coze-home', name: '扣子直连' }])
    assert.deepEqual(ctx.authorization.list(), [{
      key: 'coze-home/oauth', label: '扣子中国站账号',
      methods: [{ id: 'oauth', label: '扣子账号（浏览器登录）' }], inFlight: false,
    }])
    assert.equal(command.name, 'coze')
    assert.deepEqual(await command.handler({ rawInput: 'nonsense' }),
      { kind: 'error', text: '用法：/coze [login|logout|refresh|status]' })

    const credential = {
      access: 'access', refresh: 'refresh', expires: Date.now() + 60_000, clientId: 'client',
    }
    await ctx.credentials.modifyRecord('coze-home/oauth',
      () => Promise.resolve({ kind: 'grant', payload: credential }))
    assert.deepEqual(await new DynamicCredentials(ctx).read(), credential)
    assert.equal((await command.handler({ rawInput: 'status' })).kind, 'success')

    await fiber.restart()
    assert.deepEqual(ctx.llm.listProviders(), [{ id: 'coze-home', name: '扣子直连' }])
    assert.equal(command.name, 'coze')
  } finally {
    for (const fiber of fibers.reverse()) await fiber.dispose().catch(() => {})
    await rm(home, { recursive: true, force: true })
  }
})
