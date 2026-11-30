import { homedir } from 'node:os'
import { join } from 'node:path'

export const PROVIDER = 'coze-home'

export function dshHome(env = process.env) {
  return env.DSH_HOME?.trim() || join(env.USERPROFILE || env.HOME || homedir(), '.dsh')
}

