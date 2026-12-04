import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { LidarrError } from './lidarr';

export class NotConfiguredError extends Error {}

/** A file Lidarr reports cannot be served from the local library. */
export class FileUnavailableError extends Error {}

/** An error whose message is safe to show to clients. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function apiErrorHandler(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  if (error instanceof z.ZodError) {
    return reply.code(400).send({ error: 'Bad Request' });
  }
  if (error instanceof NotConfiguredError) {
    return reply.code(503).send({ error: 'Lidarr is not configured' });
  }
  if (error instanceof LidarrError && error.status === 404) {
    return reply.code(404).send({ error: 'Not Found' });
  }
  if (error instanceof LidarrError) {
    request.log.error({ err: error }, 'Lidarr request failed');
    return reply.code(502).send({ error: 'Lidarr request failed' });
  }
  if (error instanceof FileUnavailableError) {
    request.log.warn({ err: error }, 'File unavailable');
    return reply.code(404).send({ error: 'File not available on disk' });
  }
  if (error instanceof HttpError) {
    return reply.code(error.status).send({ error: error.message });
  }
  // Fastify's own client errors, such as malformed JSON bodies.
  if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
    return reply.code(error.statusCode).send({ error: error.message });
  }
  request.log.error({ err: error }, 'Unhandled error');
  return reply.code(500).send({ error: 'Internal Server Error' });
}
