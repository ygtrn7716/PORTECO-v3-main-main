// scripts/golden-export/canonicalJson.ts
//
// Kasa dosyalarının TEK yazım biçimi — iki koşu arasında bayt-bayt aynı çıktı için:
//   • nesne anahtarları sıralı (özyinelemeli), diziler sırası korunur
//   • JSON semantiği: undefined alan düşer, dizide undefined → null, -0 → 0
//   • sonlu olmayan sayı → {"$nonfinite":"NaN"|"Infinity"|"-Infinity"} (JSON'da null'a düşüp kaybolmasın)
//   • Map → {"$map":[[k,v],…]} (ekleme sırası), Set → {"$set":[…]}, Date → {"$date":iso}
//   • biçim: düz (yalnız ilkel değerli) nesneler ve ilkel diziler TEK satırda; geri kalan
//     1 boşluk girintili çok satır; LF; sonda tek satır sonu.

import { createHash } from "node:crypto";

export function normalize(v: unknown): unknown {
  if (v === null) return null;
  if (typeof v === "number") {
    if (Number.isFinite(v)) return Object.is(v, -0) ? 0 : v;
    return { $nonfinite: Number.isNaN(v) ? "NaN" : v > 0 ? "Infinity" : "-Infinity" };
  }
  if (typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "bigint") return { $bigint: v.toString() };
  if (v === undefined || typeof v === "function" || typeof v === "symbol") return undefined;
  if (v instanceof Date) return { $date: v.toISOString() };
  if (v instanceof Map) return { $map: [...v.entries()].map(([k, x]) => [normalize(k), normalize(x) ?? null]) };
  if (v instanceof Set) return { $set: [...v.values()].map((x) => normalize(x) ?? null) };
  if (Array.isArray(v)) return v.map((x) => normalize(x) ?? null);
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) {
      const n = normalize((v as Record<string, unknown>)[k]);
      if (n !== undefined) out[k] = n;
    }
    return out;
  }
  return undefined;
}

const isPrim = (x: unknown) => x === null || typeof x !== "object";
const isFlat = (x: unknown): boolean =>
  isPrim(x) ||
  (Array.isArray(x) ? x.every(isPrim) : Object.values(x as object).every(isPrim));

function ser(v: unknown, ind: string): string {
  if (isFlat(v)) return JSON.stringify(v);
  const next = ind + " ";
  if (Array.isArray(v)) {
    if (v.length === 0) return "[]";
    return "[\n" + v.map((x) => next + ser(x, next)).join(",\n") + "\n" + ind + "]";
  }
  const keys = Object.keys(v as object);
  if (keys.length === 0) return "{}";
  return (
    "{\n" +
    keys
      .map((k) => next + JSON.stringify(k) + ": " + ser((v as Record<string, unknown>)[k], next))
      .join(",\n") +
    "\n" +
    ind +
    "}"
  );
}

/** Kanonik metin (normalize edilmiş değerden). */
export function canonicalJson(v: unknown): string {
  return ser(normalize(v) ?? null, "") + "\n";
}

export function sha256(s: string | Buffer): string {
  return createHash("sha256").update(s).digest("hex");
}

/** Bir değerin kanonik hash'i (dosyaya yazmadan karşılaştırma için). */
export function hashOf(v: unknown): string {
  return sha256(canonicalJson(v));
}
