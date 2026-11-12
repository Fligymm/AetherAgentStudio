import { z } from 'zod';

export const configurationIdSchema = z.uuid().toLowerCase();
export const configurationVersionSchema = z.number().int().min(1).max(2147483647);
export const configurationExpectedVersionSchema = configurationVersionSchema.max(2147483646);
export const configurationTimestampSchema = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  .refine((value) => {
    const time = Date.parse(value);
    return Number.isFinite(time) && new Date(time).toISOString() === value;
  }, { message: 'Invalid UTC timestamp.' });
