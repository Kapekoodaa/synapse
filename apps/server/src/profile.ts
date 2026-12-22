import {existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'

export function profileDirectory(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  if (env.SYNAPSE_HOME) return env.SYNAPSE_HOME
  if (env.XDG_DATA_HOME) return join(env.XDG_DATA_HOME, 'synapse')
  const legacy = join(home, '.local', 'share', 'synapse')
  // Early Windows browser builds also used the Unix path. Keep that profile
  // in place, including the absolute vault paths stored in its database.
  if (platform !== 'win32' || existsSync(join(legacy, 'synapse.db'))) return legacy
  return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Synapse')
}
