import { Request, Response, NextFunction } from 'express'
import { logger } from '../utils/logger'

/**
 * Request log (replaces express-winston, which pulled in a 4 MB lodash for one log line).
 * `res.on('finish')` also fires for streamed responses, after the last byte is flushed.
 */
export function requestLoggerMiddleware(req: Request, res: Response, next: NextFunction) {
  const start = process.hrtime.bigint()
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6
    logger.info(`HTTP ${req.method} ${req.originalUrl} ${res.statusCode} ${ms.toFixed(0)}ms`, {
      ip: req.ip,
      status: res.statusCode,
      ms: Math.round(ms),
    })
  })
  next()
}
