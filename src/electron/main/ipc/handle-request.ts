import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { failure, type ErrorCode, type Result } from '../../../shared/result.js';

type MainErrorCode = Exclude<ErrorCode, 'IPC_UNAVAILABLE' | 'INVALID_RESPONSE'>;
type Stage = 'source' | 'request' | 'handler' | 'response';

export class IpcFailure extends Error {
  constructor(readonly code: MainErrorCode) {
    super(failure(code).error.message);
    this.name = 'IpcFailure';
  }
}

export interface IpcDiagnostic {
  requestId: string;
  code: MainErrorCode;
  stage: Stage;
}

export function createRequestHandler<Event, Input extends z.ZodType, Output extends z.ZodType>({
  isAllowed, requestSchema, responseSchema, execute, diagnose,
}: {
  isAllowed: (event: Event) => boolean;
  requestSchema: Input;
  responseSchema: Output;
  execute: (input: z.output<Input>, event: Event) => z.output<Output> | Promise<z.output<Output>>;
  diagnose: (diagnostic: IpcDiagnostic) => void;
}) {
  return async (event: Event, ...args: unknown[]): Promise<Result<z.output<Output>>> => {
    let stage: Stage = 'source';
    function reject(code: MainErrorCode) {
      try {
        // No exception, payload, URL, stack, or environment reaches diagnostics.
        diagnose({ requestId: randomUUID(), code, stage });
      } catch {
        // Diagnostic failures cannot change the denied/error result.
      }
      return failure(code);
    }
    try {
      if (!isAllowed(event)) return reject('FORBIDDEN');
      stage = 'request';
      const request = requestSchema.safeParse(args);
      if (!request.success) return reject('VALIDATION_ERROR');
      stage = 'handler';
      const data = await execute(request.data, event);
      stage = 'response';
      const response = responseSchema.safeParse(data);
      if (!response.success) return reject('INTERNAL_ERROR');
      return { ok: true, data: response.data };
    } catch (error) {
      return reject(stage === 'source' ? 'FORBIDDEN'
        : stage === 'handler' && error instanceof IpcFailure ? error.code : 'INTERNAL_ERROR');
    }
  };
}
