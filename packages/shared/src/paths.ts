export function canonicalNotePath(path: string): string {
  const next = path.trim().replace(/\\/g, '/')
  if (!next) return next
  return next.toLowerCase().endsWith('.md') ? next : next + '.md'
}

export function isLocalAbsolute(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)
}

export function isWindowsHost(platform = '', userAgent = ''): boolean {
  return /win/i.test(platform) || /windows/i.test(userAgent)
}

export function localDirectoryPlaceholder(kind: 'root' | 'vault', windows: boolean): string {
  if (!windows) return kind === 'vault' ? '/absolute/vault' : '/absolute/path'
  return kind === 'vault' ? 'C:\\absolute\\vault' : 'C:\\absolute\\path'
}

export function localDirectoryHelp(kind: 'root' | 'vault', windows: boolean): string {
  if (kind === 'vault') {
    return windows
      ? 'Optional existing vault. Use a drive path such as C:\\notes. Blank creates a private vault.'
      : 'Optional existing vault. Blank creates a private vault.'
  }
  return windows
    ? 'Optional absolute drive path such as C:\\projects\\demo. Blank creates a private folder.'
    : 'Optional absolute path. Blank creates a private folder.'
}
