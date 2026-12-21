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
