// POST /api/auth/register, POST /api/auth/login, POST /api/auth/logout, GET /api/auth/me

import bcrypt from "bcryptjs";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { UniqueConstraintError } from "sequelize";
import { AppError, badRequest, conflict } from "../errors.js";
import { createToken, requireAuth, TOKEN_COOKIE, TOKEN_MAX_AGE_MS } from "../middleware/auth.js";
import { checkBody, readString } from "../validation.js";

// Ce trimitem clientului despre propriul cont (niciodată passwordHash).
const publicUser = (user) => ({ id: user.id, email: user.email, displayName: user.displayName, role: user.role });

function readPassword(value) {
  // Parola nu se modifică prin trim(); bcrypt folosește doar primii 72 de octeți.
  if (typeof value !== "string" || value.length < 8 || value.length > 72) {
    throw badRequest("Parola trebuie să aibă între 8 și 72 de caractere.", { field: "password" });
  }
  return value;
}

export function createAuthRouter({ db, jwtSecret, bcryptCost, secureCookies, loginLimit }) {
  const router = Router();

  const cookieOptions = { httpOnly: true, sameSite: "strict", secure: secureCookies, path: "/" };

  // Cel mult `loginLimit` încercări de autentificare la 15 minute de pe aceeași adresă IP.
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: loginLimit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError(429, "RATE_LIMITED", "Prea multe încercări. Încercați din nou mai târziu.")),
  });

  // Înregistrarea publică creează doar conturi de licitator (rolul nu se poate alege).
  router.post("/register", async (req, res) => {
    const body = checkBody(req.body, ["email", "password", "displayName"]);
    const email = readString(body.email, "email", { min: 3, max: 254 });
    const displayName = readString(body.displayName, "displayName", { min: 2, max: 60 });
    const password = readPassword(body.password);

    const passwordHash = await bcrypt.hash(password, bcryptCost);
    let user;
    try {
      user = await db.models.User.create({ email, displayName, passwordHash, role: "bidder" });
    } catch (error) {
      if (error instanceof UniqueConstraintError) {
        throw conflict("EMAIL_TAKEN", "Există deja un cont cu acest e-mail.");
      }
      throw error;
    }
    res.status(201).json({ data: { user: publicUser(user) } });
  });

  router.post("/login", loginLimiter, async (req, res) => {
    const body = checkBody(req.body, ["email", "password"]);
    if (typeof body.email !== "string" || typeof body.password !== "string") {
      throw badRequest("E-mailul și parola sunt obligatorii.");
    }
    const email = body.email.trim().toLowerCase();
    const password = body.password;

    // unscoped(): scope-ul implicit exclude passwordHash, iar aici avem nevoie de el.
    const user = await db.models.User.unscoped().findOne({ where: { email } });
    const passwordOk = user !== null && await bcrypt.compare(password, user.passwordHash);
    if (!passwordOk) {
      // Același mesaj pentru e-mail inexistent și parolă greșită.
      throw new AppError(401, "INVALID_CREDENTIALS", "E-mailul sau parola nu sunt corecte.");
    }

    res.cookie(TOKEN_COOKIE, createToken(user, jwtSecret), { ...cookieOptions, maxAge: TOKEN_MAX_AGE_MS });
    res.json({ data: { user: publicUser(user) } });
  });

  router.post("/logout", requireAuth({ db, jwtSecret }), (_req, res) => {
    res.clearCookie(TOKEN_COOKIE, cookieOptions);
    res.status(204).end();
  });

  router.get("/me", requireAuth({ db, jwtSecret }), async (req, res) => {
    const user = await db.models.User.findByPk(req.user.id);
    res.json({ data: { user: publicUser(user) } });
  });

  return router;
}
