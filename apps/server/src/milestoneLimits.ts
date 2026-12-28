import {z} from 'zod'

// The API, local runner and restored checkpoints must accept the same limits.
export const milestoneLimits = z.object({
  autoRepair: z.boolean(),
  runChecks: z.boolean().optional(),
  parallelTests: z.boolean().optional(),
  repairLimit: z.number().int().min(1).max(5).optional(),
  retryLimit: z.number().int().min(0).max(2).optional(),
  runtimeMinutes: z.number().int().min(1).max(240).optional(),
  tokenBudget: z.number().int().min(1).max(10_000_000).optional(),
})
export type MilestoneLimits = z.infer<typeof milestoneLimits>

// An increase is an absolute total. Replaying a request must never add it twice.
export function resumeLimit(current: number, requested?: number) {
  if (requested === undefined) return current
  if (!current || !Number.isInteger(requested) || requested <= current || requested > 10_000_000)
    throw new Error('Choose a higher cumulative token budget up to 10,000,000.')
  return requested
}
