// scripts/golden-export/netGuard.ts
//
// AĞ BEKÇİSİ — globalThis.fetch'i shim istemcisi KURULMADAN önce sarar (supabase-js fetch'i
// istemci kurulurken yakalar: node_modules/@supabase/supabase-js/dist/main/lib/fetch.js:39-49).
// Shim'in (scripts/shims/supabaseService.ts) yazma/RPC engelinin ALTINDA ikinci katman:
//   • yalnız <LANSMAN origin>/rest/v1/ altına GET/HEAD geçer; /rest/v1/rpc/, auth, storage,
//     functions, başka origin, gövdeli istek → REDDEDİLİR ve ihlal listesine yazılır
//   • ges_credentials / vault tabloları ve user_integrations'ın izinli select'i dışı → REDDEDİLİR
//   • başlıklar (apikey, Authorization) ASLA kaydedilmez; yalnız accept/prefer (yanıt biçimini
//     belirledikleri için replay anahtarına girer)
// postgrest-js fetch hatasını yutup {error} döndürür (PostgrestBuilder.js:167-180) ve V3 kodu
// bazı hataları yutar (IM:211, HNA:369) → ihlal yalnız throw ile değil `violations` listesiyle
// de raporlanır; çağıran her vakadan sonra listeyi denetler.
//
// Modlar: "live" (gerçek ağ + kayıt), "replay" (yalnız kayıtlı yanıtlar; canlı ağ KAPALI),
// "closed" (her istek reddedilir).

import { createHash } from "node:crypto";

export type GuardMode = "live" | "replay" | "closed";

export type RecordedRequest = {
  seq: number;
  phase: string;
  method: string;
  /** pathname + search, gönderildiği gibi (origin'siz). */
  path: string;
  accept: string | null;
  prefer: string | null;
  status: number;
  statusText: string;
  contentType: string | null;
  contentRange: string | null;
  bodyText: string;
  bodySha256: string;
  bytes: number;
  /** Replay'de kasadan taşınır (ham metin elde yokken yeniden hesaplanmasın). */
  precisionLoss?: number;
};

export const ALLOWED_USER_INTEGRATIONS_SELECT = "provider,invoice_from,invoice_companies(method_id)";

const state = {
  installed: false,
  origin: "",
  mode: "closed" as GuardMode,
  phase: "none",
  seq: 0,
  log: [] as RecordedRequest[],
  violations: [] as string[],
  replayQueues: new Map<string, RecordedRequest[]>(),
  replayMisses: [] as string[],
  counts: { total: 0, get: 0, head: 0, blocked: 0, live: 0, replayed: 0 },
};

export function replayKey(method: string, path: string, accept: string | null, prefer: string | null): string {
  return `${method} ${path} |accept=${accept ?? ""} |prefer=${prefer ?? ""}`;
}

/** Bir isteğin politikaya uyup uymadığı — ağa çıkmadan, tek kaynak. null = uygun. */
export function policyViolation(method: string, url: URL, hasBody: boolean): string | null {
  if (url.origin !== state.origin) return `izinsiz origin ${url.origin}`;
  if (!url.pathname.startsWith("/rest/v1/")) return `izinsiz yol ${url.pathname}`;
  if (url.pathname.startsWith("/rest/v1/rpc/")) return "RPC yasak";
  if (method !== "GET" && method !== "HEAD") return `izinsiz metot ${method}`;
  if (hasBody) return "gövdeli istek yasak";
  const table = decodeURIComponent(url.pathname.slice("/rest/v1/".length));
  if (/^ges_credentials$/i.test(table) || /vault/i.test(table)) return `yasak tablo ${table}`;
  if (table === "user_integrations") {
    const sel = url.searchParams.get("select");
    if (sel !== ALLOWED_USER_INTEGRATIONS_SELECT) return `user_integrations izinsiz select (${sel})`;
  }
  return null;
}

export function installNetGuard(origin: string): void {
  if (state.installed) throw new Error("netGuard iki kez kurulamaz.");
  state.installed = true;
  state.origin = origin;
  const realFetch = globalThis.fetch.bind(globalThis);

  globalThis.fetch = async function guardedFetch(
    input: string | URL | Request,
    init?: RequestInit
  ): Promise<Response> {
    const req = input instanceof Request ? input : null;
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = String(init?.method ?? req?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers ?? req?.headers ?? undefined);
    const hasBody = init?.body != null || (req != null && req.body != null);
    state.counts.total++;

    const deny = (why: string): never => {
      state.counts.blocked++;
      const msg = `NETWORK GUARD: ${why} (${method} ${url.pathname})`;
      state.violations.push(msg);
      throw new Error(msg);
    };

    const v = policyViolation(method, url, hasBody);
    if (v) deny(v);

    const path = url.pathname + url.search;
    const accept = headers.get("accept");
    const prefer = headers.get("prefer");
    // Sıra numarası İSTEK anında verilir (Promise.all'lı V3 yollarında tamamlanma sırası değişken).
    const seq = ++state.seq;
    const phase = state.phase;

    if (state.mode === "replay") {
      const key = replayKey(method, path, accept, prefer);
      const q = state.replayQueues.get(key);
      const hit = q?.shift();
      if (!hit) {
        state.replayMisses.push(key);
        throw new Error(`REPLAY MISS: ${key}`);
      }
      state.counts.replayed++;
      state.log.push({ ...hit, seq, phase });
      const h = new Headers();
      if (hit.contentType) h.set("content-type", hit.contentType);
      if (hit.contentRange) h.set("content-range", hit.contentRange);
      const noBody = method === "HEAD" || hit.status === 204 || hit.status === 304;
      return new Response(noBody ? null : hit.bodyText, { status: hit.status, statusText: hit.statusText, headers: h });
    }
    if (state.mode !== "live") deny(`bekçi modu ${state.mode}`);

    if (method === "GET") state.counts.get++;
    else state.counts.head++;
    state.counts.live++;
    const res = await realFetch(input as RequestInfo, init);
    const bodyText = method === "HEAD" ? "" : await res.clone().text();
    state.log.push({
      seq,
      phase,
      method,
      path,
      accept,
      prefer,
      status: res.status,
      statusText: res.statusText,
      contentType: res.headers.get("content-type"),
      contentRange: res.headers.get("content-range"),
      bodyText,
      bodySha256: createHash("sha256").update(bodyText).digest("hex"),
      bytes: Buffer.byteLength(bodyText),
    });
    return res;
  } as typeof fetch;
}

export const netGuard = {
  setMode(m: GuardMode) {
    state.mode = m;
  },
  get mode() {
    return state.mode;
  },
  setPhase(p: string) {
    state.phase = p;
  },
  /** Kayıt penceresini sıfırlar (vaka başı). */
  begin() {
    state.log = [];
    state.seq = 0;
  },
  /** Pencerede şimdiye kadar kaydedilenlerin kopyası (sıfırlamaz). */
  peek(): RecordedRequest[] {
    return [...state.log].sort((a, b) => a.seq - b.seq);
  },
  /** Pencerede kaydedilenleri istek sırasıyla döndürür ve sıfırlar. */
  take(): RecordedRequest[] {
    const out = [...state.log].sort((a, b) => a.seq - b.seq);
    state.log = [];
    state.seq = 0;
    return out;
  },
  /** Yalnız selftest: beklenen (kasıtlı) ihlaller kanıta yazıldıktan sonra temizlenir. */
  resetViolationsAfterSelftest(expected: number): string[] {
    const v = state.violations.splice(0);
    if (v.length !== expected) throw new Error(`selftest: ${expected} kasıtlı ihlal beklendi, ${v.length} oldu`);
    return v;
  },
  loadReplay(entries: RecordedRequest[]) {
    state.replayQueues = new Map();
    state.replayMisses = [];
    for (const e of entries) {
      const k = replayKey(e.method, e.path, e.accept, e.prefer);
      const q = state.replayQueues.get(k) ?? [];
      q.push(e);
      state.replayQueues.set(k, q);
    }
  },
  replayLeftover(): number {
    let n = 0;
    for (const q of state.replayQueues.values()) n += q.length;
    return n;
  },
  get replayMisses() {
    return [...state.replayMisses];
  },
  get violations() {
    return [...state.violations];
  },
  get counts() {
    return { ...state.counts };
  },
  get origin() {
    return state.origin;
  },
};
