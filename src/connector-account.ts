import { randomUUID } from 'node:crypto'
import type { CredentialStore } from './credentials.ts'
import type { CozeAdapter } from './adapter.ts'
import { cancelDeviceLogin, currentDeviceLogin, startDeviceLogin } from './login.ts'
import { core } from './core.ts'

interface ConnectorAccountService {
  register(registration: unknown): () => void
}

interface LocalizedText { en: string, [language: string]: string }

function text(en: string, zh: string): LocalizedText {
  return { en, zh }
}

type OperationKind = 'login' | 'logout'

interface AccountView {
  account: { connected: boolean, name: string }
  operation?: {
    id: string
    kind: OperationKind
    phase: 'connecting'
    cancellable: boolean
    authorizationUrl?: string
  }
  result?: { id: string, kind: OperationKind, outcome: 'succeeded' | 'cancelled' | 'failed' }
}

/**
 * Register the Coze account on the host's Plugins page when the host offers
 * that surface. A host without the service, or with a different shape, keeps
 * working through the `/coze` command.
 * @param service - the host's connector account registry.
 * @param store - the credential store that holds the token.
 * @param adapter - the adapter that serves the models.
 * @param onModelsUpdated - called after the models changed.
 * @returns a disposer, or undefined when the host has no such surface.
 */
export function registerConnectorAccount(
  service: ConnectorAccountService | undefined,
  store: CredentialStore,
  adapter: CozeAdapter,
  onModelsUpdated: () => void,
  startLogin: () => Promise<{ url: string, done: Promise<void>, cancel(): void }> =
    () => startDeviceLogin(store, adapter, onModelsUpdated),
) {
  if (!service?.register) return undefined
  const listeners = new Set<() => void>()
  let view: AccountView = { account: { connected: false, name: '' } }
  let running: { url: string, done: Promise<void>, cancel(): void } | undefined
  const notify = () => { for (const listener of listeners) listener() }
  const publishAccount = async () => {
    const credential = await store.read()
    view = {
      ...view,
      account: { connected: Boolean(credential), name: credential?.name ?? '' },
    }
    notify()
  }
  try {
    const disposer = service.register({
      key: 'coze-home',
      packageName: 'dsh-coze-home',
      source: {
        snapshot: () => view,
        observe(listener: () => void) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        refresh: () => { void publishAccount() },
        async start(kind: string) {
          const operationId = randomUUID()
          if (kind === 'login') {
            const session = await startLogin()
            running = session
            view = {
              ...view,
              operation: {
                id: operationId,
                kind: 'login',
                phase: 'connecting',
                cancellable: true,
                authorizationUrl: session.url,
              },
            }
            notify()
            void session.done.then(() => {
              view = {
                ...view,
                operation: undefined,
                result: { id: operationId, kind: 'login', outcome: 'succeeded' },
              }
              void publishAccount()
            }, () => {
              view = {
                ...view,
                operation: undefined,
                result: { id: operationId, kind: 'login', outcome: 'cancelled' },
              }
              notify()
            })
            return operationId
          }
          if (kind === 'logout') {
            cancelDeviceLogin()
            if (store.clear) await store.clear()
            void core.projectChat.clearProjectSessions().catch(() => {})
            adapter.clearCatalog()
            onModelsUpdated()
            view = {
              account: { connected: false, name: '' },
              result: { id: operationId, kind: 'logout', outcome: 'succeeded' },
            }
            notify()
            return operationId
          }
          return operationId
        },
        async cancel(id: string) {
          const operation = view.operation
          if (!operation || operation.id !== id || !operation.cancellable) return
          cancelDeviceLogin()
          running?.cancel()
          running = undefined
          view = {
            ...view,
            operation: undefined,
            result: { id, kind: operation.kind, outcome: 'cancelled' },
          }
          notify()
        },
      },
      operations: [
        { kind: 'login', notice: text('Signed in to Coze', '已登录扣子账号') },
        { kind: 'logout', notice: text('Signed out of Coze', '已退出扣子账号') },
      ],
      copy: {
        title: text('Coze account', '扣子账号'),
        hint: text('Sign in with your own Coze account.', '使用你自己的扣子账号登录。'),
        activation: {
          title: text('Connect Coze', '连接扣子'),
          body: text('Sign in to use the models your Coze account can access.', '登录后即可使用该扣子账号可用的模型。'),
          connect: text('Connect', '连接'),
        },
      },
      present: (current: AccountView) => {
        if (current.operation?.kind === 'login') {
          return {
            phase: 'connecting',
            status: text('Waiting for authorization', '等待授权'),
            badge: text('Signing in', '登录中'),
            buttons: [
              {
                label: text('Open authorization page', '打开授权页'),
                variant: 'primary',
                command: { kind: 'open' },
              },
              { label: text('Cancel', '取消'), command: { kind: 'cancel' } },
            ],
            notes: [],
          }
        }
        if (current.account.connected) {
          return {
            phase: 'connected',
            status: text('Signed in', '已登录'),
            badge: text('Connected', '已连接'),
            buttons: [
              {
                label: text('Sign out', '退出登录'),
                command: { kind: 'start', operation: 'logout' },
              },
            ],
            notes: [],
          }
        }
        return {
          phase: 'disconnected',
          status: text('Not signed in', '未登录'),
          buttons: [
            {
              label: text('Sign in', '登录'),
              variant: 'primary',
              command: { kind: 'start', operation: 'login' },
            },
          ],
          connect: { kind: 'start', operation: 'login' },
          notes: [],
        }
      },
    })
    void publishAccount()
    return disposer
  } catch {
    // A host whose Plugins page shape differs keeps the `/coze` command.
    return undefined
  }
}

void currentDeviceLogin
