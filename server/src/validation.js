// Funcții mici de validare pentru corpul și parametrii cererilor.
// Fiecare întoarce valoarea curățată sau aruncă 400 VALIDATION_ERROR cu numele câmpului în `details`.
// Nu facem conversii ascunse: "100" (text) nu este acceptat acolo unde se cere un număr.

import { badRequest } from "./errors.js";

// Corpul trebuie să fie un obiect JSON și să conțină doar câmpurile permise
// (ex. un câmp `role` trimis la înregistrare este respins, nu ignorat).
export function checkBody(body, allowedFields) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw badRequest("Corpul cererii trebuie să fie un obiect JSON.");
  }
  for (const field of Object.keys(body)) {
    if (!allowedFields.includes(field)) {
      throw badRequest(`Câmpul ${field} nu este permis.`, { field });
    }
  }
  return body;
}

export function readString(value, field, { min = 1, max = 255, required = true } = {}) {
  if (value === undefined || value === null) {
    if (required) throw badRequest(`Câmpul ${field} este obligatoriu.`, { field });
    return null;
  }
  if (typeof value !== "string") {
    throw badRequest(`Câmpul ${field} trebuie să fie text.`, { field });
  }
  const text = value.trim();
  if (text.length < min || text.length > max) {
    throw badRequest(`Câmpul ${field} trebuie să aibă între ${min} și ${max} caractere.`, { field, min, max });
  }
  return text;
}

export function readInteger(value, field, { min, max }) {
  if (value === undefined || value === null) {
    throw badRequest(`Câmpul ${field} este obligatoriu.`, { field });
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw badRequest(`Câmpul ${field} trebuie să fie un număr întreg între ${min} și ${max}.`, { field, min, max });
  }
  return value;
}

// Identificatorul din URL (ex. /api/items/:id) trebuie să fie un număr întreg pozitiv.
export function readId(value) {
  if (!/^[1-9][0-9]{0,9}$/.test(String(value))) {
    throw badRequest("Identificatorul din adresă nu este valid.", { field: "id" });
  }
  return Number(value);
}

// Parametrii din query string sosesc ca text. Respingem parametrii necunoscuți și pe cei repetați
// (?page=1&page=2 ar deveni o listă), ca în seminarul 6.
export function checkQuery(query, allowedParams) {
  for (const [name, value] of Object.entries(query)) {
    if (!allowedParams.includes(name)) {
      throw badRequest(`Parametrul ${name} nu este permis.`, { param: name });
    }
    if (typeof value !== "string") {
      throw badRequest(`Parametrul ${name} trebuie să apară o singură dată.`, { param: name });
    }
  }
  return query;
}

export function readQueryInteger(query, name, { min, max, defaultValue }) {
  if (query[name] === undefined) return defaultValue;
  const value = query[name];
  if (!/^-?[0-9]{1,10}$/.test(value) || Number(value) < min || Number(value) > max) {
    throw badRequest(`Parametrul ${name} trebuie să fie un număr întreg între ${min} și ${max}.`, { param: name, min, max });
  }
  return Number(value);
}

export function readQueryChoice(query, name, choices) {
  if (query[name] === undefined) return undefined;
  if (!choices.includes(query[name])) {
    throw badRequest(`Parametrul ${name} trebuie să fie unul dintre: ${choices.join(", ")}.`, { param: name, allowed: choices });
  }
  return query[name];
}

// Paginare: implicit pagina 1, câte 12 elemente; cel mult 50 pe pagină (docs/requirements.md AC5.1).
export function readPagination(query) {
  const page = readQueryInteger(query, "page", { min: 1, max: 100_000, defaultValue: 1 });
  const limit = readQueryInteger(query, "limit", { min: 1, max: 50, defaultValue: 12 });
  return { page, limit, offset: (page - 1) * limit };
}

export function pageMeta({ page, limit }, total) {
  return { page, limit, total, totalPages: Math.ceil(total / limit) };
}

// Dată calendaristică trimisă ca text ISO 8601, ex. "2026-12-01T18:00:00.000Z".
export function readDate(value, field) {
  const date = typeof value === "string" ? new Date(value) : new Date(Number.NaN);
  if (Number.isNaN(date.getTime())) {
    throw badRequest(`Câmpul ${field} trebuie să fie o dată ISO 8601 validă.`, { field });
  }
  return date;
}
