// Only activity history is filtered. Markdown files and outbound prompts stay intact.
export function redact(text:string):string {
  return text.replace(/(authorization\s*[:=]\s*(?:bearer|basic)\s+)\S+/gi,'$1[redacted]')
    .replace(/((?:api[_-]?key|access[_-]?token|password|secret|auth[_-]?token)\b["']?\s*[:=]\s*["']?)[^\s"'&,;]{6,}/gi,'$1[redacted]')
    .replace(/\b(?:sk-[\w-]{18,}|xai-[\w-]{16,}|gh[pousr]_[\w-]{18,}|github_pat_[\w-]{16,})/g,'[redacted]')
    .replace(/-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]*PRIVATE KEY-----|$)/g,'[private key redacted]')
}
