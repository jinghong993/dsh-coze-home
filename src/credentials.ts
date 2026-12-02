import { core } from './core.ts'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dshHome } from './host.ts'

export interface Credential {
  access: string; refresh: string; expires: number; clientId: string
  accountId?: string; name?: string
}
export interface CredentialStore {
  read(): Promise<Credential | undefined>
  write(credential: Credential): Promise<void>
  clear?(): Promise<void>
}

export interface DshCredentialService {
  readRecord(key: string): Promise<{ kind: string, payload?: unknown } | undefined>
  modifyRecord(key: string, fn: () => Promise<unknown>): Promise<void>
  deleteRecord?(key: string): Promise<void>
}

export interface CredentialContext {
  get(name: string): DshCredentialService | undefined
}

export function authPath(env = process.env) { return join(dshHome(env), 'plugins', 'coze-home', 'auth.json') }

export class FileCredentials implements CredentialStore {
  private writes = Promise.resolve<unknown>(undefined)
  constructor(readonly path = authPath()) {}
  async read() {
    try {
      const data = JSON.parse(await readFile(this.path, 'utf8'))
      if (typeof data.access !== 'string' || typeof data.refresh !== 'string') return undefined
      return data as Credential
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined
      }
      throw error
    }
  }
  write(credential: Credential) {
    const task = this.writes.catch(() => undefined).then(async () => {
      await mkdir(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.${process.pid}.${randomUUID()}.tmp`
      await writeFile(temporary, JSON.stringify(credential, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
      await rename(temporary, this.path)
    })
    this.writes = task
    return task
  }
  async clear() {
    await this.writes.catch(() => undefined)
    await rm(this.path, { force: true })
  }
}

export class DshCredentials implements CredentialStore {
  constructor(
    private ctx: CredentialContext,
    private key = 'coze-home/oauth',
  ) {}
  async read() {
    const record = await this.ctx.get('credentials')?.readRecord(this.key)
    if (record?.kind !== 'grant') return undefined
    const credential = record.payload as Partial<Credential> | undefined
    if (typeof credential?.access !== 'string' || typeof credential.refresh !== 'string') {
      return undefined
    }
    return credential as Credential
  }
  async write(credential: Credential) {
    const credentials = this.ctx.get('credentials')
    if (!credentials) throw new Error('DSH 凭据服务不可用。')
    await credentials.modifyRecord(this.key, () => Promise.resolve({ kind: 'grant', payload: credential }))
  }
  async clear() {
    const credentials = this.ctx.get('credentials')
    if (!credentials) return
    // The record store keeps the current value when the mutation returns
    // nothing, so the record has to be deleted.
    if (credentials.deleteRecord) {
      await credentials.deleteRecord(this.key)
      return
    }
    await credentials.modifyRecord(this.key, () => Promise.resolve({
      kind: 'grant',
      payload: { access: '', refresh: '', expires: 0, clientId: '' },
    }))
  }
}

export class DynamicCredentials implements CredentialStore {
  private fallback: FileCredentials
  constructor(
    private ctx: CredentialContext,
    fallback = new FileCredentials(),
  ) {
    this.fallback = fallback
  }
  read() {
    const credentials = this.ctx.get('credentials')
    return credentials ? new DshCredentials(this.ctx).read() : this.fallback.read()
  }
  write(credential: Credential) {
    const credentials = this.ctx.get('credentials')
    return credentials
      ? new DshCredentials(this.ctx).write(credential)
      : this.fallback.write(credential)
  }
  async clear() {
    const credentials = this.ctx.get('credentials')
    if (credentials) return new DshCredentials(this.ctx).clear()
    return this.fallback.clear()
  }
}

export class TokenProvider {
  private pending: Promise<string | undefined> | undefined
  constructor(private store: CredentialStore) {}
  async get() {
    this.pending ??= this.load().finally(() => { this.pending = undefined })
    return this.pending
  }
  private async load() {
    const current = await this.store.read()
    if (!current) return undefined
    if (Number(current.expires) > Date.now() + 30_000) return current.access
    const next = await core.auth.refresh(current)
    const credential = { ...current, ...next }
    await this.store.write(credential)
    return credential.access
  }
}

