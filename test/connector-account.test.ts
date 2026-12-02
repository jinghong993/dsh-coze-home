import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import ConnectorAccounts from '@deepseek-ai/dsh-client-ui-connector-account'
import { registerConnectorAccount } from '../src/connector-account.ts'
import { FileCredentials } from '../src/credentials.ts'
import { CozeAdapter } from '../src/adapter.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

interface Registration {
  key: string
  source: {
    snapshot(): unknown
    start(kind: string): Promise<string>
    cancel(id: string): Promise<void>
  }
  present(view: never): {
    phase: string
    buttons: { label: { en: string }, command: { kind: string, operation?: string } }[]
    connect?: { kind: string, operation?: string }
  }
}

async function harness() {
  const home = await mkdtemp(join(tmpdir(), 'dsh-coze-connector-'))
  const store = new FileCredentials(join(home, 'auth.json'))
  const adapter = new CozeAdapter(store)
  const ctx = new Context()
  const fiber = await ctx.plugin(ConnectorAccounts)
  let registration: Registration | undefined
  const service = {
    register(value: unknown) {
      registration = value as Registration
      return (ctx.connectorAccounts as unknown as { register(v: unknown): () => void }).register(value)
    },
  }
  let updated = 0
  const fakeLogin = () => {
    let settle = () => {}
    const done = new Promise<void>((resolve, reject) => { settle = () => reject(new Error('cancelled')) })
    done.catch(() => {})
    return Promise.resolve({
      url: 'https://www.coze.cn/activate?code=abc',
      done,
      cancel: () => settle(),
    })
  }
  const disposer = registerConnectorAccount(service, store, adapter, () => { updated += 1 }, fakeLogin)
  return {
    ctx,
    store,
    disposer,
    registration: () => registration,
    updated: () => updated,
    dispose: async () => {
      await fiber.dispose().catch(() => {})
      await rm(home, { recursive: true, force: true })
    },
  }
}

test('the signed-out button carries a start command', async () => {
  const env = await harness()
  try {
    const registration = env.registration()!
    const shown = registration.present({
      account: { connected: false, name: '' },
    } as never)
    assert.equal(shown.phase, 'disconnected')
    assert.equal(shown.buttons[0].command.kind, 'start')
    assert.equal(shown.buttons[0].command.operation, 'login')
    assert.equal(shown.connect?.kind, 'start')
    assert.equal(shown.connect?.operation, 'login')
  } finally {
    await env.dispose()
  }
})

test('the signed-in button signs out and the waiting state offers the page', async () => {
  const env = await harness()
  try {
    const registration = env.registration()!
    const signedIn = registration.present({
      account: { connected: true, name: 'user' },
    } as never)
    assert.equal(signedIn.phase, 'connected')
    assert.equal(signedIn.buttons[0].command.operation, 'logout')

    const waiting = registration.present({
      account: { connected: false, name: '' },
      operation: {
        id: 'op-1', kind: 'login', phase: 'connecting',
        cancellable: true, authorizationUrl: 'https://www.coze.cn/activate',
      },
    } as never)
    assert.equal(waiting.phase, 'connecting')
    assert.deepEqual(waiting.buttons.map(button => button.command.kind), ['open', 'cancel'])
  } finally {
    await env.dispose()
  }
})

test('a login operation publishes its authorization url and settles afterwards', async () => {
  const env = await harness()
  try {
    const registration = env.registration()!
    const operationId = await registration.source.start('login')
    assert.equal(typeof operationId, 'string')
    const view = registration.source.snapshot() as {
      operation?: { authorizationUrl?: string, phase?: string }
    }
    assert.equal(view.operation?.phase, 'connecting')
    assert.match(String(view.operation?.authorizationUrl), /^https:\/\//)
    await registration.source.cancel(operationId)
    const settled = registration.source.snapshot() as {
      operation?: unknown
      result?: { outcome: string }
    }
    assert.equal(settled.operation, undefined)
    assert.equal(settled.result?.outcome, 'cancelled')
  } finally {
    await env.dispose()
  }
})

test('the registration can be withdrawn and registered again', async () => {
  const env = await harness()
  try {
    env.disposer!()
    const again = registerConnectorAccount(
      env.ctx.connectorAccounts as never, env.store, new CozeAdapter(env.store), () => {},
    )
    assert.ok(again, 'registering again after the disposer ran must work')
    again!()
  } finally {
    await env.dispose()
  }
})
