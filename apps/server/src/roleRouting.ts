import { z } from 'zod'
import { milestoneRoles, providers } from '../../../packages/shared/src/model'
import { redact } from './redact'

// Only identifiers are accepted. A model is one argument, never a provider flag.
export const routedModel = z
  .string()
  .max(128)
  .regex(/^(?:[\w][\w./#:-]*)?$/)
  .refine((text) => redact(text) === text, 'Use a model ID without credentials.')
export const roleRouting = z.partialRecord(
  z.enum(milestoneRoles),
  z.strictObject({ provider: z.enum(providers), model: routedModel }),
)
