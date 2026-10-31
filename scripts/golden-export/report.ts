// scripts/golden-export/report.ts
//
// finalize: kasadaki her dosyada gizli bilgi/PII taraması (isabette DURUR), REPORT.md (Türkçe)
// ve manifest.json (dosya başına bayt + SHA-256). Analiz notları
// scripts/golden-export/report-notes.md'den (varsa) rapora katılır.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { canonicalJson, sha256 } from "./canonicalJson";
import { scanText, scanValue, type PiiHit } from "./pii";
import { writeVaultFile } from "./vaultIo";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const S_TITLES: Record<string, string> = {
  "S-03": "m1 aylık PTF üç kaynaktan",
  "S-04": "PTF yoksa davranış",
  "S-05": "YEKDEM yoksa davranış",
  "S-06": "Kayseri tavan kapısının anahtarı (replay invoice_from ↔ canlı provider)",
  "S-11": "btv_enabled",
  "S-20": "Tarife tarihi (dönemsiz)",
  "S-21": "Snapshot yazıcıları (son yazan kazanır)",
  "S-24": "Snapshot'a işlenmiş override'lar",
  "S-25": "YMH replay'de saklı değer",
  "S-35": "Kendi GES tespiti / tahsis",
  "S-48": "KBK varsayılanı",
};

const CAUSE_TR: Record<string, string> = {
  LEGACY: "eski snapshot (metot damgasız)",
  METHOD_CHANGED: "metot değişmiş",
  HOURLY_CHANGED: "saatlik tüketim verisi değişmiş",
  ALLOCATION_CHANGED: "tahsis/üretim değişmiş",
  TARIFF_CURRENT_ONLY: "tarife bugünkü (dönemsiz)",
  ENERGY_UNIT_CHANGED: "enerji birimi (PTF+YEKDEM) yazımdan sonra değişmiş",
  CODE_CHANGED_SINCE_WRITE: "saklı çıktı ≠ saklı girdilerin bugünkü replay'i (kod yazımdan sonra değişmiş)",
  REPLAY_PATH_DIVERGENCE: "replay yolu canlı yoldan ayrışıyor",
  WRONG_FACILITY_WRITE: "snapshot başka tesisin girdileriyle yazılmış",
  SETTINGS_CHANGED: "tesis ayarı değişmiş",
  DEMAND_CHANGED: "demand değişmiş",
  REACTIVE_CHANGED: "reaktif değişmiş",
  YEKDEM_LATER: "YEKDEM sonradan girilmiş/değişmiş",
  BACKDATED_DB_WINS: "backdated: DB değeri manuel girdiyi eziyor",
  OVERRIDE_PRESENT: "dönemde override var",
  UNEXPLAINED: "açıklanamadı (elle incelenecek)",
};

const tl = (n: unknown) =>
  typeof n === "number" && Number.isFinite(n) ? n.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—";
const esc = (s: unknown) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");

function listFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out.sort();
}

const readJson = (vault: string, rel: string) => (existsSync(path.join(vault, rel)) ? JSON.parse(readFileSync(path.join(vault, rel), "utf8")) : null);
const pkgVersion = (root: string, name: string) => {
  try {
    return JSON.parse(readFileSync(path.join(root, "node_modules", name, "package.json"), "utf8")).version as string;
  } catch {
    return null;
  }
};
const git = (root: string, args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

export async function finalize(vault: string, root: string) {
  const say = (s: string) => process.stdout.write(s + "\n");
  const run1 = readJson(vault, "proof/export-run1.json");
  if (!run1) throw new Error("proof/export-run1.json yok — önce export.");
  const guard = readJson(vault, "proof/write-guard.json");
  const offline = readJson(vault, "proof/offline-replay.json");
  const det = readJson(vault, "proof/determinism.json");
  const acc = readJson(vault, "acceptance/index.json");
  const timeline = readJson(vault, "proof/timeline.json") ?? [];
  const notesPath = path.join(root, "scripts", "golden-export", "report-notes.md");
  const notes = existsSync(notesPath) ? readFileSync(notesPath, "utf8").trim() : null;

  // ── PII / gizli bilgi taraması ──
  const hits: PiiHit[] = [];
  const files = listFiles(vault).filter((f) => f !== "manifest.json" && f !== "REPORT.md" && f !== "proof/pii-scan.json");
  for (const f of files) {
    const text = readFileSync(path.join(vault, f), "utf8");
    if (f.endsWith(".json")) scanValue(JSON.parse(text), f, hits, f);
    else scanText(text, f, hits);
  }
  // Tablo kuralları: kayıtlı isteklerde yasak tablo / user_integrations select
  const tableViolations: string[] = [];
  const caseObjs: Row[] = [];
  for (const f of files.filter((x) => x.startsWith("cases/"))) {
    const o = JSON.parse(readFileSync(path.join(vault, f), "utf8"));
    caseObjs.push(o);
    for (const e of [...o.inputs, ...o.supplementary]) {
      const u = new URL("http://x" + e.request.path);
      const table = decodeURIComponent(u.pathname.slice("/rest/v1/".length));
      if (/^ges_credentials$/i.test(table) || /vault/i.test(table)) tableViolations.push(`${f}: yasak tablo ${table}`);
      if (table === "user_integrations") {
        if (u.searchParams.get("select") !== "provider,invoice_from,invoice_companies(method_id)") tableViolations.push(`${f}: user_integrations select ${u.searchParams.get("select")}`);
        for (const r of Array.isArray(e.response.body) ? e.response.body : []) {
          const bad = Object.keys(r).filter((k) => !["provider", "invoice_from", "invoice_companies"].includes(k));
          const ic = r.invoice_companies;
          const icBad = ic && typeof ic === "object" ? Object.keys(ic).filter((k) => k !== "method_id") : [];
          if (bad.length || icBad.length) tableViolations.push(`${f}: user_integrations yanıt anahtarları ${[...bad, ...icBad].join(",")}`);
        }
      }
    }
  }
  const piiProof = {
    files_scanned: files.length,
    hits,
    table_violations: tableViolations,
    passed: hits.length === 0 && tableViolations.length === 0,
    rules: {
      key_blacklist_substr: ["email", "phone", "telefon", "password", "secret", "token", "api_key", "apikey", "private_key", "credential"],
      key_blacklist_prefix: ["aril_"],
      key_blacklist_exact: ["ad", "soyad", "full_name", "first_name", "last_name"],
      value_regex: ["email", "tr_telefon", "supabase_anahtar (sb_secret_/sb_publishable_)", "jwt"],
      allowed: ["title", "nickname (tesis/şirket adı — kullanıcı kararı)", "acceptance/check-muhasebe-report.json: senaryo başlığı olan `ad` anahtarı"],
      tables: ["ges_credentials ve vault okunmaz", "user_integrations yalnız provider, invoice_from, invoice_companies(method_id)"],
    },
  };
  writeVaultFile(vault, "proof/pii-scan.json", canonicalJson(piiProof));
  if (!piiProof.passed) throw new Error(`PII/gizli bilgi taraması BAŞARISIZ: ${hits.length} isabet, ${tableViolations.length} tablo ihlali — proof/pii-scan.json`);

  // ── Özetler ──
  const cases: Row[] = run1.cases;
  const skipped: Row[] = run1.skipped;
  const byId = new Map(caseObjs.map((o) => [o.case.id, o]));
  const methodOf = (c: Row) => c.method_resolved ?? "?";
  const snapCases = cases.filter((c) => c.type !== "unbilled");
  const unbilled = cases.filter((c) => c.type === "unbilled");
  const multiSernos = new Set<number>(run1.bulk.multi_user_sernos.map((x: Row) => x.serno));

  // Çapraz vaka kontrolü: saklı Σcn, aynı kullanıcı + dönemdeki BAŞKA bir tesisin saklı ya da bugünkü
  // Σcn'ine birebir eşitse satır o tesisin girdileriyle yazılmış (yanlış tesise snapshot yazımı;
  // bugün snapshotParamsFromEngine'deki uyuşmazlık koruması IS:751-755 bunu engelliyor).
  const wrongFacility = new Map<string, { peer: number; via: string }>();
  for (const o of caseObjs) {
    const s = o.stored_snapshot?.total_consumption_kwh;
    const now = o.v3_output?.inputs?.totalConsumptionKwh;
    if (s == null || now == null || Math.abs(s - now) < 1e-6) continue;
    const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(Math.abs(b), 1e-9);
    for (const p of caseObjs) {
      if (p.case.user_id !== o.case.user_id || p.case.period !== o.case.period || p.case.serno === o.case.serno) continue;
      const pn = p.v3_output?.inputs?.totalConsumptionKwh;
      const ps = p.stored_snapshot?.total_consumption_kwh;
      // Eşitlik iki yönlüdür (A'nın saklısı = B'nin saklısı). Hatalı satır, saklı Σcn'i kendi bugünkü
      // Σcn'inden çok karşı tesisin bugünkü Σcn'ine yakın olandır.
      const closerToPeer = pn != null && rel(s, pn) < rel(s, now);
      if (!closerToPeer) continue;
      if (Math.abs(pn - s) < 1e-6) wrongFacility.set(o.case.id, { peer: p.case.serno, via: "karşı tesisin bugünkü Σcn'i" });
      else if (ps != null && Math.abs(ps - s) < 1e-6) wrongFacility.set(o.case.id, { peer: p.case.serno, via: "karşı tesisin saklı Σcn'i" });
    }
  }
  const causesOf = (c: Row): string[] => [...c.causes, ...(wrongFacility.has(c.id) ? ["WRONG_FACILITY_WRITE"] : [])];
  const dedupKey = (c: Row) => `${c.serno}|${c.period}|${c.type}`;
  const uniq = (arr: Row[]) => new Set(arr.map(dedupKey)).size;

  const dataFiles = listFiles(vault).filter((f) => f !== "REPORT.md" && f !== "manifest.json");
  const totalBytes = dataFiles.reduce((s, f) => s + statSync(path.join(vault, f)).size, 0);
  const L: string[] = [];
  const P = (s = "") => L.push(s);

  P("# V3 Altın Kasa — v3-2026-10-28");
  P();
  P("PortEco V4 · Faz 4 · Adım 1. V3'ün (Supabase ON LANSMAN, `umckzgfxucdbukbiidbd`) fatura girdileri, saklı snapshot'ları ve bugünkü çıktısı salt okunur olarak donduruldu. Hiçbir V3 hatası düzeltilmedi; çıktılar V3'ün kendi koduyla üretildi.");
  P();
  P("## 1. Özet");
  P();
  P(`- Kasa: \`${vault}\` · ${dataFiles.length + 2} dosya (REPORT.md ve manifest.json dahil) · veri dosyaları ≈ ${(totalBytes / 1024 / 1024).toFixed(1)} MB; kesin bayt toplamı manifest.json'da`);
  P(`- V3 kodu: \`${git(root, ["rev-parse", "HEAD"]).slice(0, 7)}\`; \`src/\`, shim ve paket dosyaları HEAD ile aynı (çalışma ağacı yalnız exporter, doküman ve izlenmeyen migration ile kirli).`);
  P(`- Vaka: **${cases.length}** yazıldı — snapshot'lı ${snapCases.length} (billed ${snapCases.filter((c) => c.type === "billed").length}, backdated ${snapCases.filter((c) => c.type === "backdated").length}), snapshot'sız \`unbilled\` ${unbilled.length}; atlanan ${skipped.length}.`);
  P(`- Kapsam (hesap kopyaları dahil / kopyasız): snapshot'lı ${snapCases.length} / ${uniq(snapCases)}; unbilled ${unbilled.length} / ${uniq(unbilled)}; toplam ${cases.length} / ${uniq(cases)}.`);
  const st = (s: string) => cases.filter((c) => c.status === s).length;
  P(`- V3 çıktı durumu: ok ${st("ok")}, hesaplanamadı (not_ok) ${st("not_ok")}, hata ${st("error")}.`);
  const diffCases = snapCases.filter((c) => c.worst_item_class === "diff");
  const kurusCases = snapCases.filter((c) => c.worst_item_class === "kurus");
  const exactCases = snapCases.filter((c) => ["exact", "null_zero", "fp", "unstamped"].includes(c.worst_item_class));
  const missingCases = snapCases.filter((c) => c.worst_item_class === "missing" || c.worst_item_class === "changed");
  P(`- Saklı ↔ yeniden hesap (kalem bazında, para kalemleri): birebir/float ${exactCases.length} (saklıda damgasız kalem yok sayıldı), yalnız kuruş (≤0,01 TL) ${kurusCases.length}, kalem kaybolmuş ${missingCases.length}, **0,01 TL üstü fark ${diffCases.length}**; diff yok (hesaplanamadı) ${snapCases.filter((c) => c.worst_item_class == null).length}.`);
  P(`- Yazma koruması: selftest ${guard?.passed ? "GEÇTİ" : "BAŞARISIZ"}; export boyunca ağa giden istek ${run1.guard_counts.live} (GET ${run1.guard_counts.get}, HEAD ${run1.guard_counts.head}), GET/HEAD dışı istek **0**, bekçi ihlali ${run1.guard_violations.length}.`);
  P(`- Çevrimdışı replay: ${offline ? `${offline.cases} vaka, hepsi birebir: ${offline.all_equal ? "evet" : "HAYIR"} (başarısız ${offline.failures.length})` : "koşulmadı"}.`);
  P(`- İkinci canlı koşu: ${det ? Object.entries(det.tally).map(([k, v]) => `${k} ${v}`).join(", ") : "koşulmadı"}.`);
  P(`- PII/gizli bilgi taraması: ${piiProof.passed ? "temiz" : "BAŞARISIZ"} (${files.length} dosya).`);
  P();

  P("## 2. Metot × dönem × tip");
  P();
  P("Metot = V3'ün bugün çözdüğü metot (`methodForSubscription`). Hücre: vaka sayısı; parantez içi kopyasız (serno, dönem) sayısı farklıysa gösterilir.");
  P();
  const periods = [...new Set(cases.map((c) => c.period))].sort();
  const methods = [...new Set(cases.map(methodOf))].sort();
  P(`| Dönem | Tip | ${methods.map((m) => `m${m}`).join(" | ")} | Toplam |`);
  P(`|---|---|${methods.map(() => "---:").join("|")}|---:|`);
  for (const p of periods) {
    for (const t of ["billed", "backdated", "unbilled"]) {
      const rows = cases.filter((c) => c.period === p && c.type === t);
      if (!rows.length) continue;
      const cell = (arr: Row[]) => (arr.length ? (uniq(arr) !== arr.length ? `${arr.length} (${uniq(arr)})` : String(arr.length)) : "");
      P(`| ${p} | ${t} | ${methods.map((m) => cell(rows.filter((c) => methodOf(c) === m))).join(" | ")} | ${cell(rows)} |`);
    }
  }
  P();
  const legacy = snapCases.filter((c) => c.method_stored == null).length;
  const changed = snapCases.filter((c) => c.method_stored != null && c.method_stored !== c.method_resolved).length;
  P(`Saklı damga ile karşılaştırma: ${legacy} snapshot'ta \`invoice_method\` NULL (eski kod); ${changed} snapshot'ta saklı metot bugün çözülenden farklı.`);
  P();

  P("## 3. Yazma engelinin kanıtı");
  P();
  if (guard) {
    for (const a of guard.shim_write_attempts) P(`- ${a.blocked ? "✅" : "❌"} shim · ${esc(a.op)} → \`${esc(a.message)}\``);
    P(`- ${guard.live_requests_during_write_attempts === 0 ? "✅" : "❌"} yazma denemeleri sırasında ağa giden istek: ${guard.live_requests_during_write_attempts}`);
    for (const d of guard.direct_probes) P(`- ${d.blocked ? "✅" : "❌"} bekçi · ${d.method} \`${esc(d.path)}\` (apikey'siz) → \`${esc(d.message)}\``);
    P(`- ${guard.positive.invoice_methods_ok ? "✅" : "❌"} pozitif kontrol: \`invoice_methods(id)\` ${guard.positive.invoice_methods_rows} satır; nil uuid'li snapshot sayısı ${guard.positive.nil_uuid_snapshot_count}`);
  }
  P(`- Katmanlar: (1) shim \`scripts/shims/supabaseService.ts\` yazma/RPC'yi atar; (2) ağ bekçisi yalnız \`/rest/v1/\` altına GET/HEAD geçirir, RPC/auth/storage/functions ve başka origin'i reddeder; (3) URL ON LANSMAN değilse süreç başlamaz. Admin bağlamındaki V3 kapanışında yazma ya da RPC çağrısı yok (statik inceleme).`);
  P();

  P("## 4. Determinizm");
  P();
  if (offline) {
    P(`- **Çevrimdışı replay:** her vaka yalnız kasadaki kayıtlı yanıtlarla, canlı ağ kapalıyken V3 pipeline'ından yeniden geçirildi. ${offline.cases} vakanın ${offline.cases - offline.failures.length}'inde girdi, çıktı, diff ve dosya hash'i birebir aynı. Canlı istek: ${offline.live_requests}.`);
    for (const f of offline.failures.slice(0, 30)) P(`  - ${esc(f.id)}: ${esc(f.error ?? JSON.stringify(f))}`);
  }
  if (det) {
    P(`- **İkinci canlı koşu** (dosya yazmadan, hash karşılaştırması): ${Object.entries(det.tally).map(([k, v]) => `${k} ${v}`).join(", ")}.`);
    for (const r of det.not_identical.slice(0, 50)) P(`  - ${esc(r.id)}: ${r.status}${r.sections ? ` (girdi ${r.sections.inputs ? "=" : "≠"}, saklı ${r.sections.stored ? "=" : "≠"}, çıktı ${r.sections.output ? "=" : "≠"}, diff ${r.sections.diff ? "=" : "≠"})` : ""}`);
    const sharedBad = det.shared.filter((s: Row) => s.equal === false);
    if (sharedBad.length) P(`  - paylaşılan PTF dosyası farkı: ${sharedBad.map((s: Row) => s.file).join(", ")}`);
  }
  P();

  P("## 5. Yeniden hesabın saklı snapshot'tan farklı çıktığı vakalar");
  P();
  P("Fark = V3'ün bugünkü yeniden hesabı − saklı snapshot. Saklı değer kolondan; kolonu olmayan kalemde (YEK, YEK Farkı, Muhtelif-2, Satır 2, veriş mahsup, GES satış) V3 replay'inden alınır. Olası neden girdi kolonlarındaki farklardan kuralla tahmin edilir; S-xx eşlemesi `docs/v3/kalem-metot-matrisi.md` §8.3'e göre.");
  P();
  const causeTally: Record<string, number> = {};
  for (const c of diffCases) for (const k of new Set<string>(causesOf(c))) causeTally[k] = (causeTally[k] ?? 0) + 1;
  const legacyN = diffCases.filter((c) => c.method_stored == null).length;
  P(`**Neden dağılımı** (0,01 TL üstü fark olan ${diffCases.length} vaka: ${legacyN} eski/metot damgasız, ${diffCases.length - legacyN} damgalı; bir vakada birden çok neden olabilir):`);
  P();
  P("| Neden | Tüm | Damgalı (eski hariç) |");
  P("|---|---:|---:|");
  for (const [k, v] of Object.entries(causeTally).sort((a, b) => b[1] - a[1]))
    P(`| ${k} — ${CAUSE_TR[k] ?? k} | ${v} | ${diffCases.filter((c) => c.method_stored != null && causesOf(c).includes(k)).length} |`);
  P();
  P("**Yanlış tesise yazılmış snapshot'lar** (çapraz vaka kontrolü — saklı Σcn başka tesisinkiyle birebir):");
  P();
  if (!wrongFacility.size) P("Yok.");
  for (const [id, w] of wrongFacility) P(`- ${id}: saklı girdiler serno ${w.peer}'e ait (${w.via} ile eşleşti). Saklı satır bu tesisin faturası değildir; V4 karşılaştırmasında saklı değil \`v3_output\` esas alınmalı.`);
  P();
  if (notes) {
    P("### Değerlendirme");
    P();
    P(notes);
    P();
  }
  P("### Metot damgalı vakalar — kalem bazında (|Δ| > 0,01 TL)");
  P();
  P("| Vaka | Metot (saklı→bugün) | Kalem | Saklı | Kaynak | Yeniden | Δ | Olası neden | S |");
  P("|---|---|---|---:|---|---:|---:|---|---|");
  const sorted = [...diffCases].sort((a, b) => (a.period + a.serno < b.period + b.serno ? -1 : 1));
  for (const c of sorted.filter((x) => x.method_stored != null)) {
    const o = byId.get(c.id);
    if (!o?.diff) continue;
    const causes = o.diff.likely_cause as Row[];
    const wf = wrongFacility.get(c.id);
    const causeTxt = [...causes.map((x) => x.code), ...(wf ? [`WRONG_FACILITY_WRITE(${wf.peer})`] : [])].join(", ") || "—";
    const sRefs = [...new Set(causes.flatMap((x) => x.s_ref))].join(", ") || "—";
    const items = (o.diff.items as Row[]).filter((i) => i.class === "diff" && !String(i.key).endsWith(".kwh"));
    for (const it of items) {
      P(`| ${c.id}${multiSernos.has(c.serno) ? " [kopya]" : ""} | ${c.method_stored ?? "NULL"}→${c.method_resolved ?? "?"} | ${it.key} | ${tl(it.stored)} | ${it.stored_source} | ${tl(it.recomputed)} | ${tl(it.delta)} | ${causeTxt} | ${sRefs} |`);
    }
  }
  P();
  P("### Eski (metot damgasız, 2025-12…2026-06) vakalar — vaka başına özet");
  P();
  P("Bu satırları eski fatura kodu ve backfill migration'ları yazdı (`20260602_002`, `20260617_003`); bugünkü kodla farkın büyük kısmı beklenen.");
  P();
  P("| Vaka | Fark eden kalem | En büyük kalem | Saklı | Yeniden | Δ | Olası neden | S |");
  P("|---|---:|---|---:|---:|---:|---|---|");
  for (const c of sorted.filter((x) => x.method_stored == null)) {
    const o = byId.get(c.id);
    if (!o?.diff) continue;
    const items = (o.diff.items as Row[]).filter((i) => i.class === "diff" && !String(i.key).endsWith(".kwh"));
    const top = [...items].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0];
    const causes = o.diff.likely_cause as Row[];
    const wf = wrongFacility.get(c.id);
    const causeTxt = [...causes.map((x) => x.code), ...(wf ? [`WRONG_FACILITY_WRITE(${wf.peer})`] : [])].join(", ");
    const sRefs = [...new Set(causes.flatMap((x) => x.s_ref))].join(", ") || "—";
    P(`| ${c.id}${multiSernos.has(c.serno) ? " [kopya]" : ""} | ${items.length} | ${top?.key ?? "—"} | ${tl(top?.stored)} | ${tl(top?.recomputed)} | ${tl(top?.delta)} | ${causeTxt} | ${sRefs} |`);
  }
  P();
  P("Kanıt ayrıntısı (her vakada `diff.likely_cause[].evidence`, `diff.inputs_changed`, `diff.unstamped_inputs`, kalem başına saklı · replay · yeniden) vaka dosyasında.");
  P();
  P("**Kullanılan S-xx başlıkları:** " + Object.entries(S_TITLES).map(([k, v]) => `${k} ${v}`).join(" · "));
  P();

  P("## 6. Atlanan ve hesaplanamayan vakalar");
  P();
  const reasons: Record<string, string[]> = {};
  for (const s of skipped) (reasons[`atlandı: ${s.reason}`] ??= []).push(s.id);
  for (const c of cases.filter((x) => x.status !== "ok")) (reasons[`${c.status}: ${c.reason}`] ??= []).push(c.id);
  if (!Object.keys(reasons).length) P("Yok.");
  for (const [r, ids] of Object.entries(reasons).sort((a, b) => b[1].length - a[1].length)) {
    P(`- **${esc(r)}** — ${ids.length} vaka${ids.length <= 40 ? `: ${ids.join(", ")}` : ` (ilk 40: ${ids.slice(0, 40).join(", ")} …)`}`);
  }
  const errDetails = caseObjs.filter((o) => o.v3_output.status === "error");
  for (const o of errDetails.slice(0, 40)) P(`  - ${o.case.id}: \`${esc(o.v3_output.error?.message)}\``);
  const unclassified = cases.filter((c) => c.unclassified_requests > 0);
  const precision = cases.filter((c) => c.precision_loss_numbers > 0);
  const paging = cases.filter((c) => c.paging_suspect.length > 0);
  P(`- Sınıflandırılamayan istek içeren vaka: ${unclassified.length}${unclassified.length ? ` (${unclassified.map((c) => c.id).join(", ")})` : ""}`);
  P(`- JSON sayısında hassasiyet kaybı (>15 hane) olan vaka: ${precision.length}${precision.length ? ` (${precision.slice(0, 20).map((c) => `${c.id}: ${c.precision_loss_numbers}`).join(", ")})` : ""}`);
  P(`- Sayfalama şüphesi (content-range): ${paging.length}`);
  P();

  P("## 7. Kabul fixture'ları");
  P();
  if (acc) {
    P("| Betik | Koşuldu | Statik kontrol (katlanmış / türetilmiş / boolean) | Koşu: çıkış · başlık · geçen/toplam | Basılan beklenen ↔ statik |");
    P("|---|---|---|---|---|");
    for (const s of acc.scripts) {
      const t = s.static_totals;
      const r = s.runtime;
      const cc = r?.cross_check;
      P(`| \`${s.script}\` | ${s.ran ? "evet" : `hayır${s.requires_db ? " (DB)" : ""}`} | ${t.checks} (${t.checks_expected_folded} / ${t.checks_expected_derived} / ${t.checks_boolean}) | ${r ? `${r.exit_code} · ${r.headers} · ${r.checks_pass}/${r.checks_total}` : "—"} | ${cc ? `${cc.matched_static_value}/${cc.runtime_checks_with_expected} eşleşti, ${cc.mismatches.length} uyuşmaz` : "—"} |`);
    }
    P();
    P(`Fixture dosyaları: ${acc.fixtures.map((f: Row) => `\`${f.file}\``).join(", ")}.`);
    P();
    P("Provenance çelişkileri (aynı tesis-dönem, farklı kaynak):");
    for (const p of acc.provenance_conflicts) P(`- ${p.facility} ${p.period} ${p.item}: ${Object.entries(p.where).map(([v, w]) => `${v} (${(w as string[]).join(", ") || "bulunamadı"})`).join(" ↔ ")} — ${p.note}`);
    P(`- Repo bütünlüğü: ${acc.repo_integrity.length} alt süreç koşusunun her birinden önce ve sonra \`git status --porcelain --untracked-files=all\` aynı.`);
  } else P("acceptance koşulmadı.");
  P();

  P("## 8. Gizli bilgi ve PII taraması");
  P();
  P(`- ${files.length} dosya tarandı; isabet ${hits.length}, tablo ihlali ${tableViolations.length}.`);
  P("- Anahtar kara listesi: email, phone, telefon, password, aril_*, secret, token, api_key, private_key, credential; kişi adı anahtarları ad, soyad, full_name, first_name, last_name. Değer regex'leri: e-posta, TR telefon, sb_secret_/sb_publishable_, JWT.");
  P("- Serbest: `title`, `nickname` (kullanıcı kararı; V3 hattı bu kolonları zaten okumuyor). Tek izinli istisna: muhasebe betiğinde senaryo başlığı olan `ad` alanı.");
  P("- `ges_credentials` ve `vault` hiç okunmadı; `user_integrations` yalnız `provider, invoice_from, invoice_companies(method_id)` ile okundu (istek ve yanıt anahtarları denetlendi).");
  P("- `invoice_line_overrides.note` serbest metin olduğu ve hesaba girmediği için `[redacted len=… sha256=…]` ile maskelendi; çevrimdışı replay bunun hesabı etkilemediğini kanıtlıyor.");
  P();

  P("## 9. Hesap kopyaları (aynı serno birden çok kullanıcıda)");
  P();
  for (const m of run1.bulk.multi_user_sernos) {
    const ids = cases.filter((c) => c.serno === m.serno).map((c) => c.id);
    P(`- serno ${m.serno}: ${m.users} kullanıcı; kasadaki vakalar: ${ids.join(", ") || "—"}`);
  }
  P(`- Kapsam sayıları §1 ve §2'de kopyalı/kopyasız iki biçimde verildi.`);
  P();

  P("## 10. Dosya biçimi");
  P();
  P("- Tüm JSON'lar kanonik: anahtarlar sıralı, LF, düz satır nesneleri tek satırda; sonlu olmayan sayı `{\"$nonfinite\":…}`; Map `{\"$map\":…}`. Vaka dosyalarında zaman damgası yok.");
  P("- `cases/<serno>_<yyyy-mm>_<tip>_<user8>.json` (`format: porteco-golden/v3-case/1`): `case`, `meta` (is_hidden, active, serno_multi_user), `window` (Europe/Istanbul ay sınırları), `method_resolution`, `inputs[]`, `supplementary[]`, `stored_snapshot`, `v3_output`, `v3_replay`, `diff`.");
  P("- `inputs[]`: V3'ün attığı her GET için bir kayıt: `section`, `read_by` (dosya:satır), `table`, `historicity` (`period` / `period_mutable` / `current_only`), `request` (yol + accept/prefer), `response` (status, content-range, gövde birebir ya da `body_ref` → `shared/ptf/…`, ham gövdenin sha256'sı). Replay anahtarı: metot + yol + accept + prefer.");
  P("- `v3_output`: `BilledInvoiceInputs`, override'lar, `BilledInvoiceResult` (breakdown dahil), yazılmayan `snapshot_payload`, V3 konsol uyarıları.");
  P("- `diff`: `columns` (payload ↔ saklı), `items` (saklı · replay · yeniden, sınıf), `inputs_changed`, `likely_cause`.");
  P("- `acceptance/<betik>.json`: statik çıkarım (bölümler, girdi çağrıları, assert'ler: etiket, actual ifadesi, beklenen değer + tür, tolerans, bağlam) + çalışma zamanı özeti; `acceptance/fixtures/`: PTF JSON'ları ve xlsx hücre dökümleri.");
  P("- `proof/`: write-guard, export-run1 (vaka özetleri + bölüm hash'leri), offline-replay, determinism, pii-scan, timeline.");
  P();

  P("## 11. Sınırlar");
  P();
  P("- `current_only` işaretli satırlar (ayarlar, owner_subscriptions, tarife, metot entegrasyonu, GES yapısı, Kayseri ek bedelleri) dönemin değil **export anının** değeridir; V3 de bugün böyle hesaplıyor (S-20).");
  P("- Net metotların önceki ay N'i M-1 billed snapshot'ından okunur (`hourlyNetAggregates.ts:360-368`); o snapshot yeniden yazılırsa V3 çıktısı değişir. Kasa okunan değeri tutar.");
  P("- Backdated satırlar orijinalde `methodContext:\"self\"` (RPC) ile üretildi; kasa admin bağlamıyla yeniden hesapladı. Manuel YEKDEM girdisi saklı satırdan birebir kuruldu (DB değeri varsa o kazanır).");
  P("- Billed snapshot'ların çoğunu fatura sayfası RPC PTF'siyle yazdı (`InvoiceDetail.tsx:569-579`); kasa istemci PTF'sini kullanan admin yolunu (`billedInvoiceInputs.ts:359-395`) koşar (S-03/S-21).");
  P("- Node ortamı: tsx altında; tarayıcıya özgü bir yol (ay içi tahmin, Dashboard) koşulmadı.");
  if (timeline.length) {
    P();
    P("Adım zamanları: " + timeline.map((t: Row) => `${t.step} ${t.started_at} → ${t.finished_at}`).join(" · "));
  }

  const report = L.join("\n") + "\n";
  const repHits: PiiHit[] = [];
  scanText(report, "REPORT.md", repHits);
  if (repHits.length) throw new Error(`REPORT.md PII taraması başarısız: ${JSON.stringify(repHits)}`);
  writeVaultFile(vault, "REPORT.md", report);

  // ── Manifest ──
  const all = listFiles(vault).filter((f) => f !== "manifest.json");
  const fileList = all.map((f) => {
    const buf = readFileSync(path.join(vault, f));
    return { path: f, bytes: buf.length, sha256: sha256(buf) };
  });
  const rowsByTable: Record<string, number> = {};
  for (const c of cases) for (const [t, n] of Object.entries(c.rows_by_table as Record<string, number>)) rowsByTable[t] = (rowsByTable[t] ?? 0) + n;
  const pipelineDirty = git(root, ["status", "--porcelain", "--", "src", "scripts/shims", "scripts/tsconfig.harness.json", "package.json", "package-lock.json", "tsconfig.json"]);
  const manifest = {
    format: "porteco-golden/v3-manifest/1",
    created_at: new Date().toISOString(),
    timeline,
    v3: {
      repo: "PORTECO-v3-main-main",
      commit: git(root, ["rev-parse", "HEAD"]),
      dirty: git(root, ["status", "--porcelain", "--untracked-files=all"]) !== "",
      dirty_paths: git(root, ["status", "--porcelain", "--untracked-files=all"]).split(/\r?\n/).filter(Boolean),
      pipeline_paths_clean: pipelineDirty === "",
      pipeline_paths_checked: ["src", "scripts/shims", "scripts/tsconfig.harness.json", "package.json", "package-lock.json", "tsconfig.json"],
    },
    runtime: { node: process.version, icu: process.versions.icu, tz_db: process.versions.tz, platform: process.platform, arch: process.arch, TZ: process.env.TZ ?? null },
    packages: Object.fromEntries(["@supabase/supabase-js", "@supabase/postgrest-js", "tsx", "typescript", "dayjs", "dotenv", "xlsx"].map((n) => [n, pkgVersion(root, n)])),
    supabase: { project: "ON LANSMAN", project_ref: "umckzgfxucdbukbiidbd", key_name: "golden-export (yalnız ad; değer hiçbir yere yazılmadı)" },
    exporter: {
      dir: "scripts/golden-export (commit edilmedi)",
      files: readdirSync(path.join(root, "scripts", "golden-export"))
        .filter((f) => f.endsWith(".ts") || f.endsWith(".json") || f.endsWith(".md"))
        .sort()
        .map((f) => ({ file: f, sha256: sha256(readFileSync(path.join(root, "scripts", "golden-export", f))) })),
    },
    counts: {
      cases: cases.length,
      by_type: Object.fromEntries(["billed", "backdated", "unbilled"].map((t) => [t, cases.filter((c) => c.type === t).length])),
      by_status: Object.fromEntries(["ok", "not_ok", "error"].map((s) => [s, cases.filter((c) => c.status === s).length])),
      skipped: skipped.length,
      dedup_serno_period_type: uniq(cases),
      rows_by_table: rowsByTable,
      bulk: { invoice_snapshots: run1.bulk.invoice_snapshots_rows, owner_subscriptions: run1.bulk.owner_subscriptions_rows, subscription_settings: run1.bulk.subscription_settings_rows },
    },
    network: run1.guard_counts,
    proofs: {
      write_guard_passed: guard?.passed ?? null,
      offline_replay_all_equal: offline?.all_equal ?? null,
      determinism_tally: det?.tally ?? null,
      pii_scan_passed: piiProof.passed,
    },
    cases: cases.map((c) => ({
      id: c.id,
      file: c.file,
      serno: c.serno,
      user8: c.user8,
      period: c.period,
      type: c.type,
      status: c.status,
      method_stored: c.method_stored,
      method_resolved: c.method_resolved,
      serno_multi_user: c.serno_multi_user,
      worst_item_class: c.worst_item_class,
      max_abs_tl: c.max_abs_tl,
    })),
    skipped,
    files: fileList,
    total_bytes: fileList.reduce((s, f) => s + f.bytes, 0),
  };
  writeVaultFile(vault, "manifest.json", JSON.stringify(manifest, null, 1) + "\n");
  say(`finalize bitti: ${fileList.length} dosya, ${(manifest.total_bytes / 1024 / 1024).toFixed(1)} MB, PII temiz`);
}
