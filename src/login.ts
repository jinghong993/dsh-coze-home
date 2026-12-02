import { core } from './core.ts'
import { CozeAdapter } from './adapter.ts'
import type { CredentialStore } from './credentials.ts'

interface AuthorizationSession {
  signal: AbortSignal
  notify(notice: { message: string, url?: string, code?: string }): void
  commit(record: { kind: 'grant', payload: unknown }): Promise<void>
}

/**
 * Register the native DSH authorization flow for the Coze account.
 * @param service - the DSH authorization service.
 * @param adapter - the adapter that serves the models.
 * @param onModelsUpdated - called after a login refreshed the model catalog.
 */
export function registerAuthorization(
  service: { registerFlow(flow: {
    key: string, label: string,
    methods: { id: string, label: string }[], run(session: AuthorizationSession): Promise<void>,
  }): void } | undefined,
  adapter: CozeAdapter,
  onModelsUpdated: () => void,
) {
  service?.registerFlow({
    key: 'coze-home/oauth', label: '扣子中国站账号',
    methods: [{ id: 'oauth', label: '扣子账号（浏览器登录）' }],
    async run(session) {
      const grant = await core.auth.authorize(undefined, { signal: session.signal })
      session.notify({ message: '请在扣子官方页面确认 Coze CLI 授权。', url: grant.url })
      const credential = await grant.callback(undefined, { signal: session.signal })
      if (credential.type !== 'success') throw new Error('扣子授权没有完成。')
      await session.commit({ kind: 'grant', payload: credential })
      adapter.clearCatalog()
      try {
        await adapter.refreshModels()
        onModelsUpdated()
      } catch {}
    },
  })
}

export interface DeviceLogin {
  url: string
  done: Promise<void>
  cancel(): void
}

type AuthorizeImplementation = typeof core.auth.authorize

let authorizeImplementation: AuthorizeImplementation = core.auth.authorize

/**
 * Replace the device-code authorization implementation. The default is the
 * official Coze CLI flow; a test uses this to run the login without a network.
 * @param next - the implementation to use.
 */
export function setAuthorizeImplementation(next: AuthorizeImplementation) {
  authorizeImplementation = next
}

let pending: DeviceLogin | undefined

/**
 * The device-code login that is still waiting for the official page.
 * @returns the running login, or undefined when none is running.
 */
export function currentDeviceLogin(): DeviceLogin | undefined {
  return pending
}

/**
 * Stop the running device-code login, if any.
 */
export function cancelDeviceLogin() {
  if (!pending) return
  const running = pending
  // The pending login is cleared right away, so a new one can start even
  // before the cancelled poll has settled.
  pending = undefined
  running.cancel()
}

/**
 * Start the Coze device-code login without the DSH authorization surface, so
 * the command can offer the official URL and finish the poll in the background.
 * @param store - the credential store that keeps the token.
 * @param adapter - the adapter that serves the models.
 * @param onModelsUpdated - called after a login refreshed the model catalog.
 * @returns the authorization URL and the background completion.
 */
export async function startDeviceLogin(
  store: CredentialStore,
  adapter: CozeAdapter,
  onModelsUpdated: () => void,
): Promise<DeviceLogin> {
  if (pending) return pending
  const controller = new AbortController()
  const session = await authorizeImplementation(undefined, { signal: controller.signal })
  let cancelled = false
  const done = session.callback(undefined, { signal: controller.signal }).then(async credential => {
    // A cancelled attempt never writes a credential.
    if (cancelled || credential.type !== 'success') {
      if (credential.type !== 'success') throw new Error('扣子授权没有完成。')
      return
    }
    await store.write(credential as never)
    adapter.clearCatalog()
    try {
      await adapter.refreshModels()
      onModelsUpdated()
    } catch {}
  }).finally(() => {
    if (pending?.done === done) pending = undefined
  })
  const login: DeviceLogin = {
    url: session.url,
    done,
    cancel() {
      cancelled = true
      controller.abort(new Error('扣子授权已取消'))
    },
  }
  pending = login
  void done.catch(() => {}).finally(() => {
    if (pending === login) pending = undefined
  })
  return login
}
