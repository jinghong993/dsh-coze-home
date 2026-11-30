import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { FileCredentials } from '../src/credentials.ts'

const sample = { access: 'new-access', refresh: 'new-refresh', expires: Date.now() + 3600_000, clientId: 'client' }

test('the credential file persists only the current account token', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-coze-test-'))
  try {
    const file = join(directory, 'auth.json')
    const store = new FileCredentials(file)
    await store.write(sample)
    assert.deepEqual(await store.read(), sample)
    const raw = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(raw.access, 'new-access')
    assert.equal(Object.hasOwn(raw, 'token'), false)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('a damaged credential file is ignored instead of breaking the plugin', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-coze-test-'))
  try {
    const file = join(directory, 'auth.json')
    await (await import('node:fs/promises')).writeFile(file, '{not json')
    assert.equal(await new FileCredentials(file).read(), undefined)
  } finally { await rm(directory, { recursive: true, force: true }) }
})



