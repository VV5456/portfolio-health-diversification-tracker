import { ErrorRequestHandler, RequestHandler } from 'express';

export interface ErrorDetail {
  field?: string;
  issue: string;
}

/**
 * Throw this from any controller to send a structured error:
 *   { "error": { "code": "...", "message": "...", "details": [...] } }
 * Express 5 forwards errors thrown in async handlers to errorHandler automatically.
 */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: ErrorDetail[]
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new ApiError(404, 'NOT_FOUND', `Route ${req.method} ${req.originalUrl.split('?')[0]} does not exist.`));
};

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  // express.json() failed to parse the body
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Malformed JSON request body.' } });
    return;
  }

  if (err instanceof ApiError) {
    res.status(err.status).json({
      error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) }
    });
    return;
  }

  console.error('[api] unhandled error:', err);
  res.status(500).json({ error: { code: 'INTERNAL_SERVER_ERROR', message: 'An internal error occurred.' } });
};
