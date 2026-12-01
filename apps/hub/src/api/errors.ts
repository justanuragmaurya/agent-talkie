import type { ErrorRequestHandler } from "express";
import * as z from "zod/v4";
import type { ApiErrorBody } from "@repo/shared";
import { HubError } from "../errors.js";
import type { Logger } from "../logger.js";

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err, req, res, _next) => {
    if (res.headersSent) return;
    let status = 500;
    let body: ApiErrorBody = { error: "internal_error", message: "Something went wrong" };

    if (err instanceof HubError) {
      status = err.status;
      body = { error: err.code, message: err.message, ...(err.details === undefined ? {} : { details: err.details }) };
    } else if (err instanceof z.ZodError) {
      status = 400;
      body = { error: "bad_request", message: z.prettifyError(err), details: err.issues };
    } else if (err?.type === "entity.parse.failed") {
      status = 400;
      body = { error: "bad_request", message: "Request body is not valid JSON" };
    } else if (err?.type === "entity.too.large") {
      status = 413;
      body = { error: "too_large", message: "Request body is too large" };
    } else {
      logger.error({ err, method: req.method, path: req.originalUrl.split("?")[0] }, "unhandled error");
    }
    res.status(status).json(body);
  };
}
