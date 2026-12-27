export default function aiErrorHandler(err, req, res, _next) {
  const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600
    ? err.status
    : 500;

  console.error(
    JSON.stringify({
      level: "error",
      requestId: req?.requestId || null,
      method: req?.method,
      path: req?.originalUrl,
      status,
      message: err?.message || "Unknown error",
      timestamp: new Date().toISOString(),
    })
  );

  if (res.headersSent) {
    return;
  }

  const isProduction = process.env.NODE_ENV === "production";
  const publicMessage =
    err?.publicMessage ||
    (status < 500 && err?.message ? err.message : null) ||
    (!isProduction && err?.message ? err.message : "Internal server error.");

  res.status(status).json({
    success: false,
    error: publicMessage,
    requestId: req?.requestId || undefined,
  });
}