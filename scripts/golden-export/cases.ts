// scripts/golden-export/cases.ts
//
// Vaka listesi + V3 pipeline'ının YAZMASIZ başsız koşusu + kasa biçimi.
// Akış (V3'ün kendi admin yolu, backdatedInvoice.ts:400-443 ve InvoiceOverridesAdmin.tsx:436-524
// ile aynı; upsertInvoiceSnapshot ÇAĞRILMAZ):
//   fetchBilledInvoiceInputs(admin) → fetchInvoiceOverrides → buildBreakdownFromInputs
//   → snapshotParamsFromEngine → buildInvoiceSnapshotPayload (saf)
//   + saklı satırın V3 replay'i (buildSnapshotBreakdown / recomputeSnapshotTotalWithMahsup, saf)
// Her vaka öncesi V3 önbellekleri temizlenir (GA önbellek anahtarında userId yok).
// Girdiler elle toplanmaz: netGuard V3'ün attığı her GET'i ve yanıtını birebir kaydeder;
// burada yalnız bölüm etiketi (kural tablosu) eklenir.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { supabase } from "@/lib/supabase";
import { dayjsTR } from "@/lib/dayjs";
import {
  buildBreakdownFromInputs,
  fetchBilledInvoiceInputs,
  type BilledInvoiceInputs,
  type BilledInvoiceResult,
  type YekdemFallback,
} from "@/components/utils/billedInvoiceInputs";
import { fetchInvoiceOverrides, type InvoiceOverrides } from "@/components/utils/invoiceOverrides";
import {
  buildInvoiceSnapshotPayload,
  buildSnapshotBreakdown,
  recomputeSnapshotTotalWithMahsup,
  snapshotParamsFromEngine,
} from "@/components/utils/invoiceSnapshots";
import {
  clearInvoiceMethodCache,
  methodForSubscription,
  resolveInvoiceMethods,
} from "@/lib/invoiceMethods";
import { clearGesAllocationCache } from "@/components/utils/gesAllocation";
import { clearHourlyNetAggregatesCache } from "@/components/utils/hourlyNetAggregates";
import { clearMedasVerisKesintiCache } from "@/lib/ges/medasVerisKesinti";
import { canonicalJson, hashOf, sha256 } from "./canonicalJson";
import { computeDiff, type CaseDiff } from "./diff";
import { netGuard, type RecordedRequest } from "./netGuard";
import { scanValue, type PiiHit } from "./pii";
import type { SelftestProof } from "./selftest";
import { writeVaultFile } from "./vaultIo";

export const CASE_FORMAT = "porteco-golden/v3-case/1";
export const UNBILLED_PERIODS: [number, number][] = [
  [2026, 7],
  [2026, 8],
  [2026, 9],
];

type Row = Record<string, unknown>;
export type CaseType = "billed" | "backdated" | "unbilled";

export type CaseSpec = {
  userId: string;
  serno: number;
  year: number;
  month: number;
  type: CaseType;
  stored: Row | null;
  meta: { is_hidden: boolean | null; active: boolean | null; serno_multi_user: boolean };
};

export type CaseSummary = {
  id: string;
  file: string;
  user8: string;
  serno: number;
  period: string;
  type: CaseType;
  status: "ok" | "not_ok" | "error";
  reason: string | null;
  method_stored: number | null;
  method_resolved: number | null;
  method_source: string | null;
  invoice_from: string | null;
  provider: string | null;
  serno_multi_user: boolean;
  is_hidden: boolean | null;
  active: boolean | null;
  worst_item_class: string | null;
  max_abs_tl: number | null;
  items_diff: number | null;
  causes: string[];
  rows_by_table: Record<string, number>;
  unclassified_requests: number;
  precision_loss_numbers: number;
  paging_suspect: string[];
};

export class AbortExport extends Error {}

const pad2 = (n: number) => String(n).padStart(2, "0");
export const periodOf = (y: number, m: number) => `${y}-${pad2(m)}`;
export const caseIdOf = (s: { serno: number; year: number; month: number; type: string; userId: string }) =>
  `${s.serno}_${periodOf(s.year, s.month)}_${s.type}_${s.userId.slice(0, 8)}`;

// ── V3 önbellekleri ────────────────────────────────────────────────────────
function clearV3Caches() {
  clearInvoiceMethodCache(); // invoiceMethods.ts:186
  clearGesAllocationCache(); // gesAllocation.ts:219
  clearHourlyNetAggregatesCache(); // hourlyNetAggregates.ts:209
  clearMedasVerisKesintiCache(); // medasVerisKesinti.ts:58
}

// ── Ay penceresi (billedInvoiceInputs.ts:287-291, 595-608 ile aynı ifade) ─────
export function windowOf(y: number, m: number) {
  const ms = dayjsTR().date(1).year(y).month(m - 1).startOf("month");
  const prev = dayjsTR().date(1).year(y).month(m - 1).subtract(1, "month").startOf("month");
  return {
    tz: "Europe/Istanbul",
    start_iso: ms.toDate().toISOString(),
    end_iso: ms.clone().add(1, "month").toDate().toISOString(),
    prev_start_iso: prev.toDate().toISOString(),
    prev_end_iso: prev.clone().add(1, "month").toDate().toISOString(),
    prev_period: periodOf(prev.year(), prev.month() + 1),
    source: "billedInvoiceInputs.ts:287-291 (M), :595-608 (M-1)",
  };
}
type Win = ReturnType<typeof windowOf>;

// ── V3 konsol çıktısı (uyarılar: dispatcher fallback'leri vb.) ─────────────────
const scrubPaths = (s: string) =>
  s.replace(/[A-Za-z]:[\\/][^\s'"`)]*?PORTECO-v3-main-main[\\/]/g, "<repo>/").replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, "<user>");

function captureConsole() {
  const buf: { level: string; text: string }[] = [];
  const orig = { warn: console.warn, error: console.error, log: console.log, info: console.info };
  const fmt = (a: unknown) =>
    a instanceof Error ? `${a.name}: ${a.message}` : typeof a === "string" ? a : (() => {
      try {
        return JSON.stringify(a)?.slice(0, 500) ?? String(a);
      } catch {
        return String(a);
      }
    })();
  for (const level of ["warn", "error", "log", "info"] as const) {
    console[level] = (...args: unknown[]) => buf.push({ level, text: scrubPaths(args.map(fmt).join(" ")) });
  }
  return {
    buf,
    restore() {
      Object.assign(console, orig);
    },
  };
}

// ── Override notu: serbest metin, hesapta kullanılmaz → tip korunarak maskelenir ─
const REDACTED = /^\[redacted len=\d+ sha256=[0-9a-f]{12}\]$/;
// İdempotent: replay'de kasadaki maskeli değer ikinci kez maskelenmez.
const redactNote = (s: string) => (REDACTED.test(s) ? s : `[redacted len=${s.length} sha256=${sha256(s).slice(0, 12)}]`);

function sanitizeOverrides(ov: InvoiceOverrides | null | undefined): unknown {
  if (!ov) return ov ?? null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(ov)) {
    out[k] = v && typeof v.note === "string" ? { ...v, note: redactNote(v.note) } : v;
  }
  return out;
}

function errInfo(e: unknown) {
  if (e instanceof Error) return { name: e.name, message: scrubPaths(e.message) };
  if (e && typeof e === "object") {
    const o = e as Record<string, unknown>;
    return { name: String(o.name ?? "Error"), message: scrubPaths(String(o.message ?? JSON.stringify(o))), code: o.code ?? null };
  }
  return { name: "Error", message: String(e) };
}

// ── İstek → bölüm etiketi ─────────────────────────────────────────────────
const HISTORICITY: Record<string, string> = {
  consumption_hourly: "period",
  epias_ptf_hourly: "period",
  subscription_yekdem: "period_mutable",
  demand_monthly: "period_mutable",
  invoice_line_overrides: "period_mutable",
  invoice_snapshots: "period_mutable",
  osb_aylik_fiyatlar: "period_mutable",
  subscription_settings: "current_only",
  owner_subscriptions: "current_only",
  distribution_tariff_official: "current_only",
  user_integrations: "current_only",
  ges_plants: "current_only",
  ges_mahsup_assignments: "current_only",
  kayseri_ek_bedeller: "current_only",
};

function classifyRequest(rec: RecordedRequest, spec: CaseSpec, win: Win): { table: string; section: string; read_by: string } {
  const u = new URL("http://x" + rec.path);
  const table = decodeURIComponent(u.pathname.slice("/rest/v1/".length));
  const sp = u.searchParams;
  const sel = sp.get("select") ?? "";
  const eq = (k: string) => sp.getAll(k).find((x) => x.startsWith("eq."))?.slice(3) ?? null;
  const gte = sp.getAll("ts").find((x) => x.startsWith("gte."))?.slice(4) ?? null;
  const w = gte === win.start_iso ? "M" : gte === win.prev_start_iso ? "M-1" : gte ? `other:${gte}` : "-";
  const own = eq("subscription_serno") === String(spec.serno);
  const per = eq("period_year") && eq("period_month") ? periodOf(Number(eq("period_year")), Number(eq("period_month"))) : null;
  const cur = periodOf(spec.year, spec.month);
  const pf = rec.phase === "supplementary" ? "supplementary." : rec.phase === "exporter" ? "exporter." : "";
  const r = (section: string, read_by: string) => ({ table, section: pf + section, read_by });

  switch (table) {
    case "consumption_hourly":
      if (sel === "ts,cn,ri,rc,gn" && own) return r(`consumption_hourly.${w}`, "billedInvoiceInputs.ts:295 → paginatedFetch.ts:38-49");
      if (sel === "ts,cn" && own) return r(`consumption_hourly.${w}.cn`, "billedInvoiceInputs.ts:610 → paginatedFetch.ts:38-49");
      if (sel === "ts,cn,gn,ri,rc" && own) return r(`consumption_hourly.loader.${w}`, "hourlyNetAggregates.ts:236-244 → paginatedFetch.ts:38-49");
      if (sel === "ts,cn,gn") return r(`consumption_hourly.allocation.${own ? "own" : `peer_${eq("subscription_serno")}`}.${w}`, "gesAllocation.ts:298-306 → paginatedFetch.ts:38-49");
      break;
    case "epias_ptf_hourly":
      return r(`epias_ptf_hourly.${w}`, w === "M" ? "billedInvoiceInputs.ts:359 → paginatedFetch.ts:127-136 (aynı pencere: hourlyNetAggregates.ts:282)" : "hourlyNetAggregates.ts:282 → paginatedFetch.ts:127-136");
    case "subscription_yekdem":
      if (sel === "yekdem_value,usd_kur") return r("subscription_yekdem.M.value_usd_kur", "billedInvoiceInputs.ts:198");
      if (sel === "diger_degerler") return r("subscription_yekdem.M.diger_degerler", "billedInvoiceInputs.ts:237");
      if (sel === "yekdem_value,yekdem_final" && per === win.prev_period) return r("subscription_yekdem.M-1", "billedInvoiceInputs.ts:218 / hourlyNetAggregates.ts:336-343");
      if (sel === "yekdem_value,yekdem_final" && per === cur) return r("subscription_yekdem.M.final", "hourlyNetAggregates.ts:480 → :336-343 (m7)");
      break;
    case "subscription_settings":
      if (sel.startsWith("kbk,")) return r("subscription_settings.bii", "billedInvoiceInputs.ts:431");
      if (sel === "subscription_serno,trafo_kaybi_saatlik") return r("subscription_settings.allocation_t", "gesAllocation.ts:174-180");
      if (sel === "trafo_kaybi_saatlik,unit_price_adjustment") return r("subscription_settings.m7", "hourlyNetAggregates.ts:474-479");
      if (sel === "terim,gerilim,tarife") return r("subscription_settings.m8", "hourlyNetAggregates.ts:641-646");
      if (sel === "invoice_method_override") return r("subscription_settings.method_override", "golden-export (metot çözümü; V3 bu satırı BII:431'de okur)");
      break;
    case "owner_subscriptions":
      if (sel === "multiplier,btv_enabled,provider") return r(eq("user_id") ? "owner_subscriptions" : "owner_subscriptions.fallback", eq("user_id") ? "billedInvoiceInputs.ts:460" : "billedInvoiceInputs.ts:474");
      if (sel === "provider") return r("owner_subscriptions.provider", "golden-export (metot çözümü; V3 bu satırı BII:460'ta okur)");
      break;
    case "distribution_tariff_official":
      if (sel.startsWith("dagitim_bedeli,")) return r("distribution_tariff_official", "billedInvoiceInputs.ts:520");
      if (sel === "dagitim_uretici_1,reaktif_bedel") return r("distribution_tariff_official.m8", "hourlyNetAggregates.ts:657-663");
      break;
    case "demand_monthly":
      return r("demand_monthly", "billedInvoiceInputs.ts:556");
    case "invoice_line_overrides":
      if (sel.includes("item_key")) return r("invoice_line_overrides", "invoiceOverrides.ts:197-203 (kolonlar :129-130)");
      if (sel === "is_excluded,amount_override") return r("invoice_line_overrides.m7_gddk", "hourlyNetAggregates.ts:481-489");
      break;
    case "user_integrations":
      return r("method.user_integrations", "invoiceMethods.ts:143-147");
    case "ges_mahsup_assignments":
      return r("allocation.ges_mahsup_assignments", "gesAllocation.ts:106-110");
    case "ges_plants":
      return r("allocation.ges_plants", "gesAllocation.ts:139-142");
    case "invoice_snapshots":
      if (sel === "net_positive_draw_kwh")
        return r(eq("invoice_method") === "8" ? "prev_month.osb_net_kwh" : "prev_month.net_positive_draw_kwh", eq("invoice_method") === "8" ? "hourlyNetAggregates.ts:565-575" : "hourlyNetAggregates.ts:360-368");
      break;
    case "osb_aylik_fiyatlar":
      return r("osb_aylik_fiyatlar", rec.phase === "supplementary" ? "hourlyNetAggregates.ts:624-634 sorgusu (V3 bu vakada okumuyor)" : "hourlyNetAggregates.ts:624-634");
    case "kayseri_ek_bedeller":
      return r("kayseri_ek_bedeller", rec.phase === "supplementary" ? "InvoiceDetail.tsx:762-767 sorgusu (kart; BII okumuyor)" : "hourlyNetAggregates.ts:635-640");
  }
  return { table, section: pf + "unclassified", read_by: "?" };
}

// ── JSON sayı belirteçlerinde hassasiyet kaybı (>15 anlamlı hane, double'a sığmayan) ──
function precisionLossNumbers(text: string): number {
  let n = 0;
  let inStr = false;
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (inStr) {
      if (c === "\\") i += 2;
      else {
        if (c === '"') inStr = false;
        i++;
      }
      continue;
    }
    if (c === '"') {
      inStr = true;
      i++;
      continue;
    }
    if (c === "-" || (c >= "0" && c <= "9")) {
      let j = i + 1;
      while (j < text.length && /[0-9eE+\-.]/.test(text[j])) j++;
      const tok = text.slice(i, j);
      const digits = tok.replace(/^-/, "").split(/[eE]/)[0].replace(".", "").replace(/^0+/, "").replace(/0+$/, "");
      if (digits.length > 15) {
        const back = Number(tok).toExponential(digits.length - 1).replace(/^-/, "").split("e")[0].replace(".", "").replace(/0+$/, "");
        if (back !== digits) n++;
      }
      i = j;
      continue;
    }
    i++;
  }
  return n;
}

// ── Paylaşılan PTF gövdeleri (içerik adresli) ────────────────────────────────
export class SharedStore {
  files = new Map<string, { sha: string; text: string }>();
  constructor(private vaultDir: string | null) {}
  putPtf(period: string, offset: string, body: unknown, rawSha: string): string {
    const file = `shared/ptf/${period}_o${offset}_${rawSha.slice(0, 12)}.json`;
    if (!this.files.has(file)) this.files.set(file, { sha: rawSha, text: canonicalJson({ body }) });
    return file;
  }
  read(file: string): unknown {
    const hit = this.files.get(file);
    if (hit) return (JSON.parse(hit.text) as { body: unknown }).body;
    if (!this.vaultDir) throw new Error(`paylaşılan dosya yok: ${file}`);
    const text = readFileSync(path.join(this.vaultDir, file), "utf8");
    return (JSON.parse(text) as { body: unknown }).body;
  }
}

type VaultEntry = {
  order: number;
  phase: string;
  section: string;
  read_by: string;
  table: string;
  historicity: string;
  request: { method: string; path: string; accept: string | null; prefer: string | null };
  response: {
    status: number;
    status_text: string;
    content_type: string | null;
    content_range: string | null;
    raw_sha256: string;
    raw_bytes: number;
    rows: number | null;
    precision_loss_numbers: number;
    body?: unknown;
    body_text?: string;
    body_ref?: string;
  };
  redactions?: string[];
};

const PHASE_RANK: Record<string, number> = { v3_pipeline: 0, exporter: 1, supplementary: 2 };

function toVaultEntries(log: RecordedRequest[], spec: CaseSpec, win: Win, shared: SharedStore) {
  const sorted = [...log].sort(
    (a, b) =>
      (PHASE_RANK[a.phase] ?? 9) - (PHASE_RANK[b.phase] ?? 9) ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
      (a.accept ?? "").localeCompare(b.accept ?? "") ||
      (a.prefer ?? "").localeCompare(b.prefer ?? "") ||
      a.seq - b.seq
  );
  return sorted.map((rec, i): VaultEntry => {
    const { table, section, read_by } = classifyRequest(rec, spec, win);
    let body: unknown;
    let bodyText: string | undefined;
    const redactions: string[] = [];
    const isJson = (rec.contentType ?? "").includes("json") && rec.bodyText !== "";
    if (isJson) {
      try {
        body = JSON.parse(rec.bodyText);
      } catch {
        bodyText = rec.bodyText;
      }
    } else if (rec.bodyText !== "") bodyText = rec.bodyText;
    if (table === "invoice_line_overrides" && Array.isArray(body)) {
      body = (body as Row[]).map((row, j) => {
        if (typeof row.note === "string") {
          redactions.push(`[${j}].note`);
          return { ...row, note: redactNote(row.note) };
        }
        return row;
      });
    }
    const rows = Array.isArray(body) ? body.length : body != null ? 1 : null;
    const response: VaultEntry["response"] = {
      status: rec.status,
      status_text: rec.statusText,
      content_type: rec.contentType,
      content_range: rec.contentRange,
      raw_sha256: rec.bodySha256,
      raw_bytes: rec.bytes,
      rows,
      precision_loss_numbers: rec.precisionLoss ?? precisionLossNumbers(rec.bodyText),
    };
    if (table === "epias_ptf_hourly" && body !== undefined) {
      const u = new URL("http://x" + rec.path);
      const gte = u.searchParams.getAll("ts").find((x) => x.startsWith("gte."))?.slice(4) ?? "";
      const per = gte ? dayjsTR(gte).format("YYYY-MM") : "na";
      response.body_ref = shared.putPtf(per, u.searchParams.get("offset") ?? "0", body, rec.bodySha256);
    } else if (bodyText !== undefined) response.body_text = bodyText;
    else if (body !== undefined) response.body = body;
    return {
      order: i,
      phase: rec.phase,
      section,
      read_by,
      table,
      historicity: HISTORICITY[table] ?? "unknown",
      request: { method: rec.method, path: rec.path, accept: rec.accept, prefer: rec.prefer },
      response,
      ...(redactions.length ? { redactions } : {}),
    };
  });
}

/** Kasa girdisinden replay kaydı (gövde JSON.stringify ile yeniden kurulur; V3 aynı değerleri parse eder). */
function fromVaultEntries(entries: VaultEntry[], shared: SharedStore): RecordedRequest[] {
  return entries.map((e, i) => {
    const body = e.response.body_ref ? shared.read(e.response.body_ref) : e.response.body;
    const bodyText = e.response.body_text ?? (body === undefined ? "" : JSON.stringify(body));
    return {
      seq: i + 1,
      phase: e.phase,
      method: e.request.method,
      path: e.request.path,
      accept: e.request.accept,
      prefer: e.request.prefer,
      status: e.response.status,
      statusText: e.response.status_text,
      contentType: e.response.content_type,
      contentRange: e.response.content_range,
      bodyText,
      bodySha256: e.response.raw_sha256,
      bytes: e.response.raw_bytes,
      precisionLoss: e.response.precision_loss_numbers,
    };
  });
}

const firstRow = (log: RecordedRequest[], pred: (r: RecordedRequest) => boolean): Row | null => {
  const r = log.find(pred);
  if (!r || !r.bodyText) return null;
  try {
    const b = JSON.parse(r.bodyText);
    return Array.isArray(b) ? ((b[0] as Row) ?? null) : (b as Row);
  } catch {
    return null;
  }
};
const selOf = (p: string) => new URL("http://x" + p).searchParams.get("select");
const tableOf = (p: string) => new URL("http://x" + p).pathname.slice("/rest/v1/".length);

// ── Tek vaka ─────────────────────────────────────────────────────────────
export type CaseRun = { obj: Row; summary: CaseSummary; skip: string | null; hashes: Record<string, string>; pii: PiiHit[] };

export async function runCase(spec: CaseSpec, shared: SharedStore): Promise<CaseRun> {
  const id = caseIdOf(spec);
  const win = windowOf(spec.year, spec.month);
  const violationsBefore = netGuard.violations.length;
  clearV3Caches();
  const con = captureConsole();
  netGuard.begin();

  const invoiceType = spec.type === "backdated" ? "backdated" : "billed";
  const st = spec.stored;
  const yekdemFallback: YekdemFallback | undefined =
    spec.type === "backdated" && st
      ? {
          yekdemValue: st.monthly_yekdem as number | null,
          usdKur: st.usd_kur as number | null,
          digerDegerler: st.diger_degerler as number | null,
          prevYekdemValue: st.prev_yekdem_tahmini as number | null,
          prevYekdemFinal: st.prev_yekdem_gerceklesen as number | null,
        }
      : undefined;

  let status: CaseSummary["status"] = "ok";
  let reason: string | null = null;
  let error: unknown = null;
  let inputs: BilledInvoiceInputs | null = null;
  let overrides: InvoiceOverrides | null = null;
  let overridesError: unknown = null;
  let result: BilledInvoiceResult | null = null;
  let payload: Row | null = null;
  let methodRes: Row | null = null;
  let replay: Row | null = null;
  let recorded: RecordedRequest[] = [];

  try {
    netGuard.setPhase("v3_pipeline");
    try {
      const res = await fetchBilledInvoiceInputs({
        supabase,
        userId: spec.userId,
        subscriptionSerno: spec.serno,
        periodYear: spec.year,
        periodMonth: spec.month,
        methodContext: "admin",
        yekdemFallback,
      });
      if (res.ok) inputs = res.inputs;
      else {
        status = "not_ok";
        reason = res.reason;
      }
    } catch (e) {
      status = "error";
      error = e;
      reason = "fetchBilledInvoiceInputs fırlattı";
    }
    // Override'lar: admin sayfası BII ile birlikte yükler (IOA:436-457); backdated hata → null (BI:414-424).
    try {
      overrides = await fetchInvoiceOverrides({
        userId: spec.userId,
        subscriptionSerno: spec.serno,
        periodYear: spec.year,
        periodMonth: spec.month,
      });
    } catch (e) {
      overridesError = e;
      overrides = null;
      if (spec.type !== "backdated" && status === "ok") {
        status = "error";
        error = e;
        reason = "fetchInvoiceOverrides fırlattı";
      }
    }
    if (inputs && status === "ok") {
      try {
        result = buildBreakdownFromInputs(inputs, overrides ?? undefined);
        const params = snapshotParamsFromEngine({
          userId: spec.userId,
          subscriptionSerno: spec.serno,
          inputs,
          result,
          overrides,
          invoiceType,
        });
        payload = buildInvoiceSnapshotPayload(
          invoiceType === "backdated"
            ? {
                ...params,
                monthlyYekdem: inputs.monthlyYekdem,
                monthlyPtf: inputs.monthlyPTF,
                kbk: inputs.kbk,
                prevYekdemTahmini: inputs.mahsupNaturalYekdemValue,
                prevYekdemGerceklesen: inputs.mahsupNaturalYekdemFinal,
              }
            : params
        ) as Row;
      } catch (e) {
        status = "error";
        error = e;
        reason = "breakdown/payload üretimi fırlattı";
      }
    }

    // Metot çözümü (bilgi): BII'nin okuduğu satırlar varsa onlardan, yoksa dar okumayla.
    netGuard.setPhase("exporter");
    const live = netGuard.peek();
    const settingsRow = firstRow(live, (r) => tableOf(r.path) === "subscription_settings" && (selOf(r.path) ?? "").startsWith("kbk,"));
    let override: unknown = settingsRow ? settingsRow.invoice_method_override ?? null : undefined;
    let provider: string | null | undefined = inputs ? inputs.provider : undefined;
    if (provider === undefined) {
      const os = firstRow(live, (r) => tableOf(r.path) === "owner_subscriptions" && selOf(r.path) === "multiplier,btv_enabled,provider" && r.path.includes("user_id="));
      if (os) provider = (os.provider as string) ?? null;
    }
    if (override === undefined) {
      const q = await supabase.from("subscription_settings").select("invoice_method_override").eq("user_id", spec.userId).eq("subscription_serno", spec.serno).maybeSingle();
      override = q.data?.invoice_method_override ?? null;
    }
    if (provider === undefined) {
      const q = await supabase.from("owner_subscriptions").select("provider").eq("user_id", spec.userId).eq("subscription_serno", spec.serno).maybeSingle();
      provider = (q.data?.provider as string) ?? null;
    }
    const map = await resolveInvoiceMethods({ context: "admin", supabase, userId: spec.userId });
    const mfs = methodForSubscription(map, provider, override);
    methodRes = {
      method_id: mfs.methodId,
      invoice_from: mfs.invoiceFrom,
      source: mfs.source,
      override_raw: override ?? null,
      provider: provider ?? null,
      v3_inputs_method_id: inputs?.invoiceMethodId ?? null,
      stored_stamp: st ? { invoice_method: st.invoice_method ?? null, invoice_from: st.invoice_from ?? null } : null,
      read_by: "invoiceMethods.ts:143-147 (user_integrations), :259-275 (methodForSubscription); override billedInvoiceInputs.ts:500",
    };

    // Ek okumalar: V3 bu vakada okumuyor ama kullanıcı listesinde (Kayseri kartı, OSB fiyatı).
    netGuard.setPhase("supplementary");
    if (provider === "vhs_kayseri" || mfs.invoiceFrom === "kayseri_osb") {
      await supabase
        .from("kayseri_ek_bedeller")
        .select("iletim_bedeli_aktif_tuketim, osb_dagitim_kullanim_bedeli, lisanssiz_uretim_cekis_bedeli")
        .eq("user_id", spec.userId)
        .eq("subscription_serno", spec.serno)
        .maybeSingle();
      await supabase
        .from("osb_aylik_fiyatlar")
        .select("period_year, period_month, enerji_birim_fiyati, yekdem_fark_birim_fiyati")
        .eq("company_key", mfs.invoiceFrom || "kayseri_osb")
        .or(`period_year.lt.${spec.year},and(period_year.eq.${spec.year},period_month.lte.${spec.month})`)
        .order("period_year", { ascending: false })
        .order("period_month", { ascending: false })
        .limit(1)
        .maybeSingle();
    }

    // Saklı satırın V3 replay'i (saf; bugünkü override'larla — V3 yüzeyleri de böyle gösterir).
    if (st) {
      try {
        const b = buildSnapshotBreakdown(st, overrides);
        replay = { breakdown: b, total_with_mahsup: recomputeSnapshotTotalWithMahsup(st, overrides), error: null };
      } catch (e) {
        replay = { breakdown: null, total_with_mahsup: recomputeSnapshotTotalWithMahsup(st, overrides), error: errInfo(e) };
      }
    }
  } finally {
    netGuard.setPhase("none");
    recorded = netGuard.take();
    con.restore();
  }

  const newViolations = netGuard.violations.slice(violationsBefore);
  if (newViolations.length) throw new AbortExport(`${id}: ağ bekçisi ihlali → ${newViolations.join(" | ")}`);
  if (netGuard.mode === "replay" && netGuard.replayMisses.length) throw new AbortExport(`${id}: replay kaçağı → ${netGuard.replayMisses.join(" | ")}`);
  for (const c of con.buf) {
    if (/READ-ONLY harness|NETWORK GUARD/.test(c.text)) throw new AbortExport(`${id}: koruma hatası V3 içinde yutuldu → ${c.text}`);
  }
  if (error && /READ-ONLY harness|NETWORK GUARD/.test(String((error as Error).message ?? error)))
    throw new AbortExport(`${id}: koruma hatası → ${(error as Error).message}`);

  const entries = toVaultEntries(recorded, spec, win, shared);
  const inputsEntries = entries.filter((e) => e.phase !== "supplementary");
  const supplementary = entries.filter((e) => e.phase === "supplementary");

  // Sayfalama şüphesi: 1000'lik tam sayfanın ardından devam sayfası yoksa (paginatedFetch.ts:56).
  const paging_suspect: string[] = [];
  for (const e of entries) {
    if ((e.table === "consumption_hourly" || e.table === "epias_ptf_hourly") && e.response.rows != null && e.response.rows !== 1000) {
      const cr = e.response.content_range;
      if (cr && /\/\d+$/.test(cr)) {
        const total = Number(cr.split("/")[1]);
        const off = Number(new URL("http://x" + e.request.path).searchParams.get("offset") ?? 0);
        if (off + e.response.rows < total) paging_suspect.push(`${e.section}: ${off}+${e.response.rows} < ${total}`);
      }
    }
  }

  const v3_output = {
    status,
    reason,
    error: error ? errInfo(error) : null,
    overrides_error: overridesError ? errInfo(overridesError) : null,
    yekdem_fallback: yekdemFallback ?? null,
    inputs,
    overrides: sanitizeOverrides(overrides),
    result,
    snapshot_payload: payload,
    console: con.buf,
    pipeline:
      "fetchBilledInvoiceInputs(admin) → fetchInvoiceOverrides → buildBreakdownFromInputs → snapshotParamsFromEngine → buildInvoiceSnapshotPayload (yazım yok)",
  };

  let diff: CaseDiff | null = null;
  if (st && payload && result) {
    diff = computeDiff({
      stored: st,
      payload,
      breakdown: result.breakdown,
      result,
      inputs,
      replayBreakdown: (replay?.breakdown as unknown) ?? null,
      replayTotalWithMahsup: (replay?.total_with_mahsup as number) ?? null,
      overrides,
      invoiceType: spec.type,
    });
  }

  const obj: Row = {
    format: CASE_FORMAT,
    case: {
      id,
      user_id: spec.userId,
      user8: spec.userId.slice(0, 8),
      serno: spec.serno,
      period: periodOf(spec.year, spec.month),
      invoice_type: spec.type,
    },
    meta: spec.meta,
    window: win,
    method_resolution: methodRes,
    inputs: inputsEntries,
    supplementary,
    stored_snapshot: st,
    v3_output,
    v3_replay: replay,
    diff,
  };

  const pii: PiiHit[] = [];
  scanValue(obj, id, pii, `cases/${id}.json`);

  const rows_by_table: Record<string, number> = {};
  for (const e of inputsEntries) rows_by_table[e.table] = (rows_by_table[e.table] ?? 0) + (e.response.rows ?? 0);

  let skip: string | null = null;
  if (spec.type === "unbilled") {
    const m = inputsEntries.filter((e) => e.section === "consumption_hourly.M");
    const rows = m.flatMap((e) => (Array.isArray(e.response.body) ? (e.response.body as Row[]) : []));
    const sumCn = rows.reduce((s, r) => s + (Number(r.cn) || 0), 0);
    if (rows.length === 0) skip = "M ayında saatlik tüketim satırı yok";
    else if (!(sumCn > 0)) skip = "M ayında Σcn = 0";
  }

  const summary: CaseSummary = {
    id,
    file: `cases/${id}.json`,
    user8: spec.userId.slice(0, 8),
    serno: spec.serno,
    period: periodOf(spec.year, spec.month),
    type: spec.type,
    status,
    reason,
    method_stored: st?.invoice_method != null ? Number(st.invoice_method) : null,
    method_resolved: (methodRes?.method_id as number) ?? null,
    method_source: (methodRes?.source as string) ?? null,
    invoice_from: (methodRes?.invoice_from as string) ?? null,
    provider: (methodRes?.provider as string) ?? null,
    serno_multi_user: spec.meta.serno_multi_user,
    is_hidden: spec.meta.is_hidden,
    active: spec.meta.active,
    worst_item_class: diff?.summary.worst_item_class ?? null,
    max_abs_tl: diff?.summary.max_abs_tl ?? null,
    items_diff: diff?.summary.items_diff ?? null,
    causes: diff?.likely_cause.map((c) => c.code) ?? [],
    rows_by_table,
    unclassified_requests: entries.filter((e) => e.section.endsWith("unclassified")).length,
    precision_loss_numbers: entries.reduce((s, e) => s + e.response.precision_loss_numbers, 0),
    paging_suspect,
  };

  const hashes = {
    file: sha256(canonicalJson(obj)),
    inputs: hashOf({ inputs: inputsEntries, supplementary }),
    stored: hashOf(st),
    output: hashOf({ method_resolution: methodRes, v3_output, v3_replay: replay }),
    diff: hashOf(diff),
  };
  return { obj, summary, skip, hashes, pii };
}

// ── Vaka listesi ─────────────────────────────────────────────────────────
async function fetchAllRows<T = Row>(make: () => { range: (a: number, b: number) => PromiseLike<{ data: T[] | null; error: unknown }> }): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await make().range(from, from + 999);
    if (error) throw new AbortExport(`toplu okuma hatası: ${JSON.stringify(error)}`);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

export async function enumerateCases(): Promise<{ specs: CaseSpec[]; bulk: Row }> {
  netGuard.setPhase("bulk");
  netGuard.begin();
  const snaps = await fetchAllRows(() =>
    supabase
      .from("invoice_snapshots")
      .select("*")
      .in("invoice_type", ["billed", "backdated"])
      .order("user_id")
      .order("subscription_serno")
      .order("period_year")
      .order("period_month")
      .order("invoice_type")
  );
  const os = await fetchAllRows<{ user_id: string; subscription_serno: number }>(() =>
    supabase.from("owner_subscriptions").select("user_id, subscription_serno").order("user_id").order("subscription_serno")
  );
  const ss = await fetchAllRows<{ user_id: string; subscription_serno: number; is_hidden: boolean | null; active: boolean | null }>(() =>
    supabase.from("subscription_settings").select("user_id, subscription_serno, is_hidden, active").order("user_id").order("subscription_serno")
  );
  const bulkLog = netGuard.take();
  netGuard.setPhase("none");

  const usersBySerno = new Map<number, Set<string>>();
  for (const r of os) {
    const s = usersBySerno.get(Number(r.subscription_serno)) ?? new Set();
    s.add(r.user_id);
    usersBySerno.set(Number(r.subscription_serno), s);
  }
  for (const r of snaps as Row[]) {
    const s = usersBySerno.get(Number(r.subscription_serno)) ?? new Set();
    s.add(String(r.user_id));
    usersBySerno.set(Number(r.subscription_serno), s);
  }
  const ssKey = new Map(ss.map((r) => [`${r.user_id}|${r.subscription_serno}`, r]));
  const metaOf = (u: string, s: number) => {
    const r = ssKey.get(`${u}|${s}`);
    return { is_hidden: r?.is_hidden ?? null, active: r?.active ?? null, serno_multi_user: (usersBySerno.get(s)?.size ?? 0) > 1 };
  };

  const specs: CaseSpec[] = [];
  const billedKeys = new Set<string>();
  for (const r of snaps as Row[]) {
    const userId = String(r.user_id);
    const serno = Number(r.subscription_serno);
    const year = Number(r.period_year);
    const month = Number(r.period_month);
    const type = String(r.invoice_type) as CaseType;
    if (type === "billed") billedKeys.add(`${userId}|${serno}|${year}|${month}`);
    specs.push({ userId, serno, year, month, type, stored: r, meta: metaOf(userId, serno) });
  }
  for (const [year, month] of UNBILLED_PERIODS) {
    for (const r of os) {
      const k = `${r.user_id}|${r.subscription_serno}|${year}|${month}`;
      if (billedKeys.has(k)) continue;
      specs.push({ userId: r.user_id, serno: Number(r.subscription_serno), year, month, type: "unbilled", stored: null, meta: metaOf(r.user_id, Number(r.subscription_serno)) });
    }
  }
  specs.sort((a, b) => (caseIdOf(a) < caseIdOf(b) ? -1 : caseIdOf(a) > caseIdOf(b) ? 1 : 0));

  const bulk = {
    requests: bulkLog.map((r) => ({ path: r.path, status: r.status, raw_sha256: r.bodySha256, raw_bytes: r.bytes })),
    invoice_snapshots_rows: snaps.length,
    owner_subscriptions_rows: os.length,
    subscription_settings_rows: ss.length,
    multi_user_sernos: [...usersBySerno.entries()].filter(([, s]) => s.size > 1).map(([serno, s]) => ({ serno, users: s.size })),
  };
  return { specs, bulk };
}

export { writeVaultFile };

const progress = (s: string) => process.stdout.write(s);

// ── export (1. koşu) ─────────────────────────────────────────────────────
export async function exportAll(vaultDir: string, selftest: SelftestProof) {
  const shared = new SharedStore(null);
  const { specs, bulk } = await enumerateCases();
  progress(`vaka adayı: ${specs.length}\n`);
  const written: { summary: CaseSummary; hashes: Record<string, string> }[] = [];
  const skipped: { id: string; type: string; reason: string }[] = [];
  let i = 0;
  for (const spec of specs) {
    i++;
    const run = await runCase(spec, shared);
    if (run.pii.length) throw new AbortExport(`${run.summary.id}: gizli/PII kuralı ihlali → ${JSON.stringify(run.pii.slice(0, 5))}`);
    if (run.skip) {
      skipped.push({ id: run.summary.id, type: spec.type, reason: run.skip });
    } else {
      writeVaultFile(vaultDir, run.summary.file, canonicalJson(run.obj));
      written.push({ summary: run.summary, hashes: run.hashes });
    }
    if (i % 25 === 0 || i === specs.length) progress(`  ${i}/${specs.length} (yazılan ${written.length}, atlanan ${skipped.length})\n`);
  }
  for (const [file, { text }] of shared.files) writeVaultFile(vaultDir, file, text);
  const run1 = {
    selftest,
    bulk,
    cases: written.map((w) => ({ ...w.summary, hashes: w.hashes })),
    skipped,
    shared: [...shared.files.entries()].map(([file, v]) => ({ file, raw_sha256: v.sha, file_sha256: sha256(v.text) })),
    guard_counts: netGuard.counts,
    guard_violations: netGuard.violations,
  };
  writeVaultFile(vaultDir, "proof/export-run1.json", canonicalJson(run1));
  return run1;
}

// ── verify-offline (kasadan, ağ kapalı) ─────────────────────────────────────
export async function verifyOffline(vaultDir: string) {
  const shared = new SharedStore(vaultDir);
  const files = readdirSync(path.join(vaultDir, "cases")).filter((f) => f.endsWith(".json")).sort();
  const results: Row[] = [];
  let i = 0;
  for (const f of files) {
    i++;
    const obj = JSON.parse(readFileSync(path.join(vaultDir, "cases", f), "utf8"));
    const c = obj.case;
    const [y, m] = String(c.period).split("-").map(Number);
    const spec: CaseSpec = { userId: c.user_id, serno: c.serno, year: y, month: m, type: c.invoice_type, stored: obj.stored_snapshot, meta: obj.meta };
    const entries: VaultEntry[] = [...obj.inputs, ...obj.supplementary];
    netGuard.loadReplay(fromVaultEntries(entries, shared));
    netGuard.setMode("replay");
    let r: Row;
    try {
      const run = await runCase(spec, shared);
      const orig = {
        inputs: hashOf({ inputs: obj.inputs, supplementary: obj.supplementary }),
        output: hashOf({ method_resolution: obj.method_resolution, v3_output: obj.v3_output, v3_replay: obj.v3_replay }),
        diff: hashOf(obj.diff),
        file: sha256(readFileSync(path.join(vaultDir, "cases", f), "utf8")),
      };
      r = {
        id: c.id,
        inputs_equal: orig.inputs === run.hashes.inputs,
        output_equal: orig.output === run.hashes.output,
        diff_equal: orig.diff === run.hashes.diff,
        file_equal: orig.file === run.hashes.file,
        leftover_responses: netGuard.replayLeftover(),
        misses: 0,
      };
    } catch (e) {
      r = { id: c.id, error: e instanceof Error ? e.message : String(e), misses: netGuard.replayMisses.length };
    }
    results.push(r);
    if (i % 50 === 0 || i === files.length) progress(`  offline ${i}/${files.length}\n`);
  }
  netGuard.setMode("closed");
  const bad = results.filter((r) => r.error || !r.inputs_equal || !r.output_equal || !r.diff_equal || !r.file_equal || r.leftover_responses);
  const proof = {
    cases: results.length,
    all_equal: bad.length === 0,
    failures: bad,
    live_requests: netGuard.counts.live,
    note: "Her vaka yalnız kasadaki kayıtlı yanıtlarla (ağ kapalı) V3 pipeline'ından yeniden geçirildi; kanonik hash'ler karşılaştırıldı.",
  };
  writeVaultFile(vaultDir, "proof/offline-replay.json", canonicalJson(proof));
  return proof;
}

// ── verify-rerun (2. canlı koşu, dosya yazmadan) ─────────────────────────────
export async function verifyRerun(vaultDir: string, selftest: SelftestProof) {
  const run1 = JSON.parse(readFileSync(path.join(vaultDir, "proof/export-run1.json"), "utf8"));
  const byId = new Map<string, Row>(run1.cases.map((c: Row) => [c.id as string, c]));
  const skipped1 = new Set<string>(run1.skipped.map((s: Row) => s.id as string));
  const shared = new SharedStore(null);
  const { specs } = await enumerateCases();
  const out: Row[] = [];
  const seen = new Set<string>();
  let i = 0;
  for (const spec of specs) {
    i++;
    const run = await runCase(spec, shared);
    const id = run.summary.id;
    seen.add(id);
    const prev = byId.get(id) as { hashes: Record<string, string> } | undefined;
    if (run.skip) {
      out.push({ id, status: skipped1.has(id) ? "skipped_both" : "skipped_run2_only" });
      continue;
    }
    if (!prev) {
      out.push({ id, status: "new_in_run2" });
      continue;
    }
    const h = prev.hashes;
    const same = (k: string) => h[k] === run.hashes[k];
    const status = same("file")
      ? "identical"
      : !same("inputs") || !same("stored")
        ? "db_changed"
        : "nondeterministic";
    out.push({
      id,
      status,
      sections: { inputs: same("inputs"), stored: same("stored"), output: same("output"), diff: same("diff") },
    });
    if (i % 25 === 0 || i === specs.length) progress(`  rerun ${i}/${specs.length}\n`);
  }
  for (const id of byId.keys()) if (!seen.has(id)) out.push({ id, status: "missing_in_run2" });
  const sharedCmp = (run1.shared as Row[]).map((s) => {
    const now = shared.files.get(s.file as string);
    return { file: s.file, equal: now ? sha256(now.text) === s.file_sha256 : null };
  });
  const tally: Record<string, number> = {};
  for (const r of out) tally[r.status as string] = (tally[r.status as string] ?? 0) + 1;
  const proof = {
    selftest_run2: selftest,
    tally,
    not_identical: out.filter((r) => r.status !== "identical" && r.status !== "skipped_both"),
    shared: sharedCmp,
    guard_counts_run2: netGuard.counts,
    note: "2. canlı koşu dosya yazmadan yapıldı; vaka ve bölüm hash'leri 1. koşuyla karşılaştırıldı. db_changed = girdi ya da saklı satır koşular arasında değişti; nondeterministic = girdi aynı, çıktı farklı.",
  };
  writeVaultFile(vaultDir, "proof/determinism.json", canonicalJson(proof));
  return proof;
}

export function vaultExists(vaultDir: string) {
  return existsSync(path.join(vaultDir, "proof/export-run1.json"));
}
