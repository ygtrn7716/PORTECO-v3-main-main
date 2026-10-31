// scripts/golden-export/pii.ts
//
// Gizli bilgi + kişisel veri kuralları — TEK kaynak. Hem export anında (diske yazmadan önce,
// ihlalde koşu durur) hem finalize'da (kasadaki her dosya) uygulanır.
//   • anahtar adı kara listesi (alt-dize): email, phone, telefon, password, secret, token,
//     api_key/apikey, private_key, credential · önek: aril_ · birebir (kişi adı): ad, soyad,
//     full_name, first_name, last_name
//   • değer regex'leri (yalnız string değerlerde): e-posta, TR cep telefonu, sb_secret_/
//     sb_publishable_ anahtarı, JWT
//   • title / nickname SERBEST (tesis/şirket adı — kullanıcı kararı)
//   • izinli istisna (tek): acceptance/check-muhasebe-report.json içinde senaryo başlığı olan
//     `ad` anahtarı ("1) Öz tüketim …" biçimi) — kişi adı değil, betiğin senaryo adı alanı.
// Tablo kuralları (ges_credentials, vault, user_integrations select) netGuard.policyViolation'da.

export type PiiHit = { where: string; rule: string; sample: string };

const KEY_SUBSTR = ["email", "phone", "telefon", "password", "secret", "token", "api_key", "apikey", "private_key", "credential"];
const KEY_PREFIX = ["aril_"];
const KEY_EXACT = new Set(["ad", "soyad", "full_name", "first_name", "last_name"]);

const VALUE_RULES: [string, RegExp][] = [
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ["tr_telefon", /(?<![\w.,-])(?:\+?90[\s-]?)?0?5\d{2}[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}(?![\w])/],
  ["supabase_anahtar", /sb_(?:secret|publishable)_[A-Za-z0-9_-]{8,}/],
  ["jwt", /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/],
];

const SCENARIO_TITLE = /^\d+[a-z]?\) /;

export function keyRule(key: string): string | null {
  const k = key.toLowerCase();
  if (KEY_EXACT.has(k)) return `anahtar:${k}`;
  if (KEY_PREFIX.some((p) => k.startsWith(p))) return `anahtar:${k}`;
  const s = KEY_SUBSTR.find((x) => k.includes(x));
  return s ? `anahtar~${s}` : null;
}

export function valueRule(s: string): string | null {
  for (const [name, rx] of VALUE_RULES) if (rx.test(s)) return name;
  return null;
}

const mask = (s: string) => (s.length <= 6 ? "***" : s.slice(0, 3) + "…(" + s.length + ")");

/** Yapısal tarama (JSON değeri). `file` istisna kararı için kasadaki göreli yol. */
export function scanValue(v: unknown, where: string, hits: PiiHit[], file = ""): void {
  if (typeof v === "string") {
    const r = valueRule(v);
    if (r) hits.push({ where, rule: r, sample: mask(v) });
    return;
  }
  if (v === null || typeof v !== "object") return;
  if (Array.isArray(v)) {
    v.forEach((x, i) => scanValue(x, `${where}[${i}]`, hits, file));
    return;
  }
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    const kr = keyRule(k);
    const allowed =
      kr === "anahtar:ad" &&
      file === "acceptance/check-muhasebe-report.json" &&
      typeof x === "string" &&
      SCENARIO_TITLE.test(x);
    if (kr && !allowed) hits.push({ where: `${where}.${k}`, rule: kr, sample: typeof x === "string" ? mask(x) : typeof x });
    scanValue(x, `${where}.${k}`, hits, file);
  }
}

/** Ham metin taraması (REPORT.md vb. ve JSON dosyalarının metni üzerinde ikinci geçiş). */
export function scanText(text: string, where: string, hits: PiiHit[]): void {
  for (const [name, rx] of VALUE_RULES) {
    const g = new RegExp(rx.source, "g");
    for (const m of text.matchAll(g)) hits.push({ where, rule: name, sample: mask(m[0]) });
  }
}
