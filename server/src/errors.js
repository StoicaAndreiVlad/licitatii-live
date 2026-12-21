// Erori de domeniu cu cod stabil și status HTTP; formatul răspunsului este unic:
// { "error": { "code": "...", "message": "...", "details": { ... } } }

import { UniqueConstraintError, ValidationError } from "sequelize";

export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const notFound = (message = "Resursa nu a fost găsită.") => new AppError(404, "NOT_FOUND", message);
export const badRequest = (message, details) => new AppError(400, "VALIDATION_ERROR", message, details);
export const unauthorized = (message = "Trebuie să vă autentificați.") => new AppError(401, "UNAUTHENTICATED", message);
export const forbidden = (message = "Nu aveți dreptul să efectuați această operație.") => new AppError(403, "FORBIDDEN", message);
export const conflict = (code, message, details) => new AppError(409, code, message, details);

export function sendError(res, status, code, message, details) {
  const body = { error: { code, message } };
  if (details !== undefined) body.error.details = details;
  return res.status(status).json(body);
}

export function createErrorHandler({ logger = console } = {}) {
  // Express recunoaște middleware-ul de erori după cei 4 parametri.
  return function errorHandler(error, _req, res, next) {
    if (res.headersSent) return next(error);
    if (error instanceof AppError) {
      return sendError(res, error.status, error.code, error.message, error.details);
    }
    if (error?.type === "entity.parse.failed") {
      return sendError(res, 400, "INVALID_JSON", "Corpul cererii nu este JSON valid.");
    }
    if (error?.type === "entity.too.large") {
      return sendError(res, 413, "PAYLOAD_TOO_LARGE", "Corpul cererii este prea mare.");
    }
    // Constrângerile unice netratate explicit într-o rută devin 409, nu 500.
    if (error instanceof UniqueConstraintError) {
      return sendError(res, 409, "CONFLICT", "Datele intră în conflict cu o înregistrare existentă.");
    }
    // Validatorii din modelele Sequelize (ex. isEmail, isUrl) devin 400.
    if (error instanceof ValidationError) {
      const fields = error.errors.map((item) => item.path);
      return sendError(res, 400, "VALIDATION_ERROR", "Datele trimise nu sunt valide.", { fields });
    }
    // Detaliile tehnice rămân doar în jurnalul serverului, fără corpul cererii.
    logger.error?.(error);
    return sendError(res, 500, "INTERNAL_ERROR", "A apărut o eroare internă. Încercați din nou.");
  };
}
