import assert from 'node:assert/strict'
import test from 'node:test'
import { Context, Service } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import CredentialsLocal from '@deepseek-ai/dsh-credentials-local'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as plugin from '../src/index.ts'
import { DynamicCredentials } from '../src/credentials.ts'
import { cancelDeviceLogin, setAuthorizeImplementation } from '../src/login.ts'

interface FakeSession {
  url: string
  done: Promise<void>
  cancel(): void
}

function fakeAuthorize() {
  const sessions: FakeSession[] = []
  const implementation = (async (_inputs: unknown, options?: { signal?: AbortSignal }) => {
    let settle = () => {}
    const done = new Promise<void>((_resolve, reject) => {
      settle = () => reject(new Error('cancelled'))
      // The real poll stops when its signal aborts, so the fake does too.
      options?.signal?.addEventListener('abort', () => settle(), { once: true })
    })
    done.catch(() => {})
    const session: FakeSession = {
      url: 'https://www.coze.cn/activate?code=abc',
      done,
      cancel: () => settle(),
    }
    sessions.push(session)
    return {
      url: session.url,
      method: 'auto',
      callback: (_code?: unknown, context?: { signal?: AbortSignal }) => {
        context?.signal?.addEventListener('abort', () => settle(), { once: true })
        return done
      },
    }
  }) as unknown as typeof import('../src/core.ts').core.auth.authorize
  return { implementation, sessions }
}

async function harness() {
  const home = await mkdtemp(join(tmpdir(), 'dsh-coze-cmd-'))
  const commands: {
    name: string
    handler: (invocation: { rawInput: string }) => Promise<{ kind: string, text: string }>
  }[] = []
  class FakeCommands extends Service {
    constructor(ctx: never) { super(ctx, 'commands') }
    register(definition: (typeof commands)[number]) { commands.push(definition) }
  }
  const ctx = new Context()
  const fibers: { dispose(): Promise<void> }[] = []
  fibers.push(await ctx.plugin(LlmRuntime))
  const fiber = await ctx.plugin(plugin)
  fibers.push(fiber)
  fibers.push(await ctx.plugin(CredentialsLocal, { dshHome: home }))
  fibers.push(await ctx.plugin(AuthorizationService))
  fibers.push(await ctx.plugin(FakeCommands, []))
  await fiber.restart()
  const command = commands.find(entry => entry.name === 'coze')!
  return {
    ctx,
    command,
    store: new DynamicCredentials(ctx as never),
    dispose: async () => {
      cancelDeviceLogin()
      for (const entry of fibers.reverse()) await entry.dispose().catch(() => {})
      await rm(home, { recursive: true, force: true })
    },
  }
}

test('a running login is reported by status and repeated by login', async () => {
  const { implementation, sessions } = fakeAuthorize()
  setAuthorizeImplementation(implementation)
  const env = await harness()
  try {
    const started = await env.command.handler({ rawInput: 'login' })
    assert.equal(started.kind, 'success')
    assert.match(started.text, /www\.coze\.cn\/activate/)

    const status = await env.command.handler({ rawInput: 'status' })
    assert.equal(status.kind, 'success')
    assert.match(status.text, /www\.coze\.cn\/activate/)

    const again = await env.command.handler({ rawInput: 'login' })
    assert.match(again.text, /www\.coze\.cn\/activate/)
    assert.equal(sessions.length, 1, 'a second login must not start a new authorization')
  } finally {
    await env.dispose()
  }
})

test('the logout command stops a running login', async () => {
  const { implementation, sessions } = fakeAuthorize()
  setAuthorizeImplementation(implementation)
  const env = await harness()
  try {
    await env.command.handler({ rawInput: 'login' })
    const result = await env.command.handler({ rawInput: 'logout' })
    assert.equal(result.kind, 'success')
    assert.equal(sessions.length, 1)
    await assert.rejects(sessions[0].done)
  } finally {
    await env.dispose()
  }
})
