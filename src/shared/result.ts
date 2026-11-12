import { z } from 'zod';

export const errorCodeSchema = z.enum([
  'VALIDATION_ERROR',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'DATABASE_ERROR',
  'INTERNAL_ERROR',
  'IPC_UNAVAILABLE',
  'INVALID_RESPONSE',
  'ENDPOINT_REJECTED',
  'CREDENTIAL_UNAVAILABLE',
  'PROVIDER_AUTH_FAILED',
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_TIMEOUT',
  'PROVIDER_CANCELLED',
  'PROVIDER_RESPONSE_INVALID',
]);

export type ErrorCode = z.infer<typeof errorCodeSchema>;

const messages: Record<ErrorCode, string> = {
  VALIDATION_ERROR: 'The request is invalid.',
  FORBIDDEN: 'The request is not allowed.',
  NOT_FOUND: 'The requested resource was not found.',
  CONFLICT: 'The request conflicts with the current state.',
  DATABASE_ERROR: 'Local storage is unavailable.',
  INTERNAL_ERROR: 'The operation could not be completed.',
  IPC_UNAVAILABLE: 'The desktop connection is unavailable.',
  INVALID_RESPONSE: 'The desktop response is invalid.',
  ENDPOINT_REJECTED: 'The model endpoint is not allowed.',
  CREDENTIAL_UNAVAILABLE: 'The model credential is unavailable.',
  PROVIDER_AUTH_FAILED: 'The model provider rejected the credential.',
  PROVIDER_UNAVAILABLE: 'The model provider is unavailable.',
  PROVIDER_TIMEOUT: 'The model provider did not respond in time.',
  PROVIDER_CANCELLED: 'The model request was cancelled.',
  PROVIDER_RESPONSE_INVALID: 'The model provider returned an invalid response.',
};

export const publicErrorSchema = z.strictObject({
  code: errorCodeSchema,
  message: z.string().min(1).max(160),
}).refine((error) => error.message === messages[error.code], {
  message: 'Public errors must use the fixed message for their code.',
});

export type PublicError = z.infer<typeof publicErrorSchema>;
export type Result<T> =
  | { ok: true; data: T }
  | { ok: false; error: PublicError };

export function failure(code: ErrorCode): { ok: false; error: PublicError } {
  return { ok: false, error: { code, message: messages[code] } };
}

export function resultSchema<T extends z.ZodType>(data: T) {
  return z.discriminatedUnion('ok', [
    z.strictObject({ ok: z.literal(true), data }),
    z.strictObject({ ok: z.literal(false), error: publicErrorSchema }),
  ]);
}
