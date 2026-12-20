export const errorMiddleware = (err, req, res, next) => {
  void next;

  let statusCode = err.statusCode || 500;
  let message = err.message || "Internal server error";
  let code = err.code;

  if (err.message === "Not allowed by CORS") {
    statusCode = 403;
  } else if (err.type === "entity.too.large") {
    statusCode = 413;
    message = "Request payload is too large.";
  } else if (err.name === "ValidationError") {
    statusCode = 400;
  } else if (err.name === "CastError") {
    statusCode = 400;
    message = `Invalid ${err.path || "identifier"}`;
  } else if (err.code === 11000) {
    statusCode = 409;
    const duplicateField = Object.keys(err.keyPattern || err.keyValue || {})[0];
    message = duplicateField
      ? `A record with this ${duplicateField} already exists.`
      : "Duplicate record already exists.";
    code = 11000;
  }

  console.error({
    brand: "Jervix",
    service: "Jervix Campaign API",
    requestId: req.id,
    message: err.message,
    stack: statusCode >= 500 ? err.stack : undefined,
    path: req.originalUrl,
    method: req.method,
    timestamp: new Date(),
  });

  res.status(statusCode).json({
    success: false,
    brand: "Jervix",
    service: "Jervix Campaign API",
    requestId: req.id,
    message,
    ...(code && { code }),
  });
};
