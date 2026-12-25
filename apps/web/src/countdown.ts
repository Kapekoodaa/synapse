export function countdown(reset: string, now: number) {
  const minutes = Math.ceil((Date.parse(reset) - now) / 60000)
  if (!Number.isFinite(minutes)) return ''
  if (minutes <= 0) return 'reset due'
  if (minutes >= 1440) return `resets in ${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`
  return `resets in ${minutes >= 60 ? Math.floor(minutes / 60) + 'h ' : ''}${minutes % 60}m`
}
