import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode = 400,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function sendError(reply: FastifyReply, request: FastifyRequest, error: unknown) {
  const requestId = request.id;
  const appError = error instanceof AppError ? error : undefined;
  const validationError = error instanceof z.ZodError ? error : undefined;
  const statusCode = appError?.statusCode ?? (validationError ? 400 : (error as FastifyError)?.statusCode ?? 500);
  const code = appError?.code ?? (validationError ? 'validation_error' : (statusCode >= 500 ? 'internal_error' : 'request_error'));
  const message = appError?.message
    ?? (validationError ? 'Request validation failed' : (statusCode >= 500 ? 'Internal server error' : (error as Error).message));

  if (statusCode >= 500) {
    request.log.error({ err: error, requestId }, 'request failed');
  }

  return reply.status(statusCode).send({
    error: {
      code,
      message,
      requestId,
      ...(appError?.details === undefined && !validationError
        ? {}
        : {
            details: appError?.details ?? validationError?.issues.map((issue) => ({
              path: issue.path,
              code: issue.code,
              message: issue.message
            }))
          })
    }
  });
}
