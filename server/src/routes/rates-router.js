import { Router } from "express";
import { badRequest } from "../errors.js";
import { requireAuth } from "../middleware/auth.js";
import { RATE_SYMBOLS } from "../rates.js";
import { checkQuery } from "../validation.js";

export function createRatesRouter({ db, jwtSecret, rates }) {
  const router = Router();

  // GET /api/rates?base=RON&symbols=EUR,USD (doar pentru utilizatori logați)
  router.get("/", requireAuth({ db, jwtSecret }), async (req, res) => {
    // verificăm parametrii: baza poate fi doar RON, monedele doar cele permise
    const query = checkQuery(req.query, ["base", "symbols"]);
    if (query.base !== undefined && query.base !== "RON") {
      throw badRequest("Singura monedă de bază acceptată este RON.", { param: "base" });
    }
    const symbols = query.symbols === undefined ? RATE_SYMBOLS : query.symbols.split(",");
    if (symbols.length === 0 || symbols.some((symbol) => !RATE_SYMBOLS.includes(symbol))) {
      throw badRequest(`Monedele acceptate sunt: ${RATE_SYMBOLS.join(", ")}.`, { param: "symbols" });
    }

    // luăm cursul și răspundem doar cu monedele cerute
    const data = await rates.getRates();
    const selected = {};
    for (const symbol of symbols) selected[symbol] = data.rates[symbol];
    res.json({ data: { ...data, rates: selected } });
  });

  return router;
}
