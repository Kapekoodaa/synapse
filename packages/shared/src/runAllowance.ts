export function runAllowance(
  used: number,
  ceiling: number,
  elapsedMs: number,
  runtimeMinutes: number,
): { tokensLeft: number | null; msLeft: number } {
  const tokensLeft = ceiling === 0 ? null : Math.max(0, ceiling - used)
  const msLeft = Math.max(0, runtimeMinutes * 60000 - elapsedMs)
  return { tokensLeft, msLeft }
}
