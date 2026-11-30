import { registerHooks } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PACKAGES = new Set([
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/schemastery',
  '@deepseek-ai/dsh-authorization',
  '@deepseek-ai/dsh-credentials',
  '@deepseek-ai/dsh-commands',
])
const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
let installed = false
let resolvingFallback = false

function packageName(specifier: string) {
  return specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]
}

function isPluginParent(parentURL: string | undefined) {
  if (!parentURL?.startsWith('file:')) return false
  try {
    const path = relative(pluginRoot, fileURLToPath(parentURL))
    return path !== '' && !path.startsWith('..') && !isAbsolute(path)
  } catch {
    return false
  }
}

function hostRoots() {
  const roots: string[] = []
  if (process.env.DSH_HOST_ROOT) roots.push(process.env.DSH_HOST_ROOT)
  const executable = dirname(process.execPath)
  roots.push(
    resolve(executable, '..', 'Resources', 'app.asar', 'dsh'),
    resolve(executable, '..', 'Resources', 'app', 'dsh'),
    resolve(executable, 'resources', 'app.asar', 'dsh'),
    resolve(executable, 'resources', 'app', 'dsh'),
  )
  const resourcesPath = (process as unknown as { resourcesPath?: string }).resourcesPath
  if (resourcesPath) {
    roots.push(join(resourcesPath, 'app.asar', 'dsh'), join(resourcesPath, 'app', 'dsh'))
  }
  return [...new Set(roots)]
}

export function initPeerResolution() {
  if (installed) return
  installed = true
  const roots = hostRoots()
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (!PACKAGES.has(packageName(specifier)) || !isPluginParent(context.parentURL)) {
        return nextResolve(specifier, context)
      }
      try {
        return nextResolve(specifier, context)
      } catch (primaryError) {
        if (resolvingFallback) throw primaryError
        for (const root of roots) {
          try {
            resolvingFallback = true
            return nextResolve(specifier, {
              ...context,
              parentURL: pathToFileURL(join(root, 'package.json')).href,
            })
          } catch {
            // Try the next packaged installation root.
          } finally {
            resolvingFallback = false
          }
        }
        throw primaryError
      }
    },
  })
}