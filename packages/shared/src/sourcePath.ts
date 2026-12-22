// Shared by source listing, exact Git blob lookup, and the Changes panel.
// The server always checks the path again using its own platform.
const MAX_PATH = 512
const SOURCE_EXT =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|txt|css|scss|sass|less|html|htm|xml|yml|yaml|toml|rs|py|go|java|kt|kts|c|h|cc|cpp|hpp|cs|rb|php|sh|bash|zsh|sql|svg|vue|svelte|lua|swift|scala|gradle|cmake|ini|cfg|conf|properties|graphql|gql|proto)$/i
const PRIVATE_KEY_NAME =
  /^(?:id_rsa|id_dsa|id_ecdsa|id_ed25519)(?:\.|$)/i
const PRIVATE_KEY_EXT = /\.(?:pem|key|p12|pfx|pkcs12|keystore|jks|kdbx)$/i
const CREDENTIAL_NAME =
  /^(?:\.env(?:\..*)?|credentials(?:\..*)?|secrets?(?:\..*)?|service[-_]?account(?:\..*)?)$/i

function hasControl(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 32 || code === 127) return true
  }
  return false
}

function windowsUnsafe(part: string): boolean {
  return (
    /[<>:"|?*]|[. ]$/.test(part) ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
  )
}

function safeRelPath(path: string, windows: boolean): boolean {
  if (
    path.length === 0 ||
    path.length > MAX_PATH ||
    hasControl(path) ||
    path.includes('\\') ||
    path.includes(':') ||
    path.startsWith('/') ||
    path.startsWith('//') ||
    /^[A-Za-z]:/.test(path)
  ) {
    return false
  }
  const parts = path.split('/')
  if (parts.some(part => part.length === 0 || part === '.' || part === '..')) return false
  if (parts.some(part => part.startsWith('.'))) return false
  if (windows && parts.some(windowsUnsafe)) return false
  return true
}

function secretPath(path: string): boolean {
  const parts = path.split('/')
  const base = parts[parts.length - 1] ?? ''
  if (PRIVATE_KEY_NAME.test(base) || PRIVATE_KEY_EXT.test(base) || CREDENTIAL_NAME.test(base)) {
    return true
  }
  return parts.some(part => /^(?:secrets?|credentials)$/i.test(part))
}

export function permitsSourcePath(path: string, windows: boolean): boolean {
  return safeRelPath(path, windows) && SOURCE_EXT.test(path) && !secretPath(path)
}
