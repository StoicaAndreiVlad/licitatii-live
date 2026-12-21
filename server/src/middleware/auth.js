// Autentificare cu JWT păstrat într-un cookie httpOnly (docs/architecture.md §8).
// Tokenul conține doar id-ul utilizatorului și rolul; la fiecare cerere utilizatorul este citit din baza de date,
// deci un cont șters nu mai poate folosi un token vechi.

import jwt from "jsonwebtoken";
import { forbidden, unauthorized } from "../errors.js";

export const TOKEN_COOKIE = "token";
export const TOKEN_MAX_AGE_MS = 8 * 60 * 60 * 1000; // 8 ore

export function createToken(user, jwtSecret) {
  return jwt.sign({ sub: String(user.id), role: user.role }, jwtSecret, {
    algorithm: "HS256",
    expiresIn: TOKEN_MAX_AGE_MS / 1000,
  });
}

// Întoarce utilizatorul pentru un token valid sau null. Folosită și de gateway-ul Socket.IO.
export async function findUserByToken(token, { db, jwtSecret }) {
  if (!token) return null;
  let payload;
  try {
    payload = jwt.verify(token, jwtSecret, { algorithms: ["HS256"] });
  } catch {
    return null; // semnătură greșită, token expirat sau malformat
  }
  return db.models.User.findByPk(Number(payload.sub));
}

export function requireAuth({ db, jwtSecret }) {
  return async (req, _res, next) => {
    const user = await findUserByToken(req.cookies?.[TOKEN_COOKIE], { db, jwtSecret });
    if (!user) throw unauthorized();
    req.user = { id: user.id, role: user.role, displayName: user.displayName };
    next();
  };
}

// Se folosește după requireAuth: requireRole("admin") sau requireRole("bidder").
export function requireRole(role) {
  return (req, _res, next) => {
    if (req.user.role !== role) return next(forbidden());
    next();
  };
}
