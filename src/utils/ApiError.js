export class ApiError extends Error {
  constructor(statusCode, message, isOperational = true, code = undefined) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = isOperational;
    this.code = code;

    Error.captureStackTrace(this, this.constructor);
  }
}
