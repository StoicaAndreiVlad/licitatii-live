import { AppError } from "./errors.js";

// monedele pentru care cerem cursul față de RON
export const RATE_SYMBOLS = ["EUR", "USD"];
// cursul se păstrează o oră, ca să nu apelăm serviciul la fiecare cerere
const CACHE_MS = 60 * 60 * 1000;
// dacă furnizorul nu răspunde în 2 secunde, renunțăm
const TIMEOUT_MS = 2000;

// furnizor fals pentru teste (fără internet): ok, timeout, error sau malformed
export function createSimulatedFetch(mode = "ok") {
  return async (_url, { signal } = {}) => {
    if (mode === "timeout") {
      return new Promise((_resolve, reject) => {
        const openConnection = setTimeout(() => {}, 60_000);
        signal?.addEventListener("abort", () => {
          clearTimeout(openConnection);
          reject(signal.reason);
        });
      });
    }
    if (mode === "error") return new Response("Eroare simulată", { status: 500 });
    if (mode === "malformed") return new Response("{ acesta nu este JSON", { status: 200 });
    return Response.json({ amount: 1, base: "RON", date: "2026-12-01", rates: { EUR: 0.2011, USD: 0.2117 } });
  };
}

export function createRatesService({
  provider = "simulator",
  baseUrl = "https://api.frankfurter.app",
  clock,
  fetchFn,
  timeoutMs = TIMEOUT_MS,
  cacheMs = CACHE_MS,
}) {
  // alegem furnizorul: simulatorul sau Frankfurter
  const source = provider === "simulator" ? "simulator" : "frankfurter";
  const doFetch = fetchFn ?? (provider === "simulator" ? createSimulatedFetch("ok") : fetch);
  let cache = null;

  // cerem cursul și verificăm că EUR și USD sunt numere pozitive
  async function fetchRates() {
    const url = `${baseUrl}/latest?from=RON&to=${RATE_SYMBOLS.join(",")}`;
    const response = await doFetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`Furnizorul a răspuns cu HTTP ${response.status}`);
    const body = await response.json();
    const rates = {};
    for (const symbol of RATE_SYMBOLS) {
      const value = body?.rates?.[symbol];
      if (typeof value !== "number" || !(value > 0)) throw new Error(`Răspuns invalid pentru ${symbol}`);
      rates[symbol] = value;
    }
    return rates;
  }

  // forma răspunsului; stale = true când dăm o valoare veche
  const result = (stale) => ({
    base: "RON",
    rates: { ...cache.rates },
    fetchedAt: cache.fetchedAt.toISOString(),
    source,
    stale,
  });

  // 1. dacă cache-ul e valid îl dăm direct
  // 2. altfel cerem cursul de la furnizor
  // 3. la eroare dăm ultima valoare (stale) sau 503 dacă nu avem niciuna
  async function getRates() {
    const now = clock.now();
    if (cache && now.getTime() - cache.fetchedAt.getTime() < cacheMs) return result(false);
    try {
      cache = { rates: await fetchRates(), fetchedAt: now };
      return result(false);
    } catch {
      if (cache) return result(true);
      throw new AppError(503, "RATES_UNAVAILABLE", "Cursul valutar nu este disponibil momentan.");
    }
  }

  return { getRates };
}
