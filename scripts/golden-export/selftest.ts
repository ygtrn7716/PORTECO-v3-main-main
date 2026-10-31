// scripts/golden-export/selftest.ts
//
// Yazma engelinin KANITI — her canlı koşunun başında. Her deneme, iki koruma katmanı da
// çökse bile garantili no-op olacak biçimde kurulur:
//   (a) shim istemcisiyle invoice_snapshots üzerinde
//       update/delete → user_id = nil uuid (hiçbir satırla eşleşmez)
//       insert({}) / upsert({}) → user_id NOT NULL ihlali (DB reddeder)
//       rpc("__golden_guard_probe") → var olmayan fonksiyon
//       Beşi de shim'de "READ-ONLY harness" ile durmalı; ağa 0 istek.
//   (b) bekçiye doğrudan, apikey'siz POST /rest/v1/rpc/… ve PATCH …?user_id=eq.<nil> →
//       bekçide reddedilmeli (aşsa bile: anahtarsız 401 + boş küme + olmayan fonksiyon).
//   (c) pozitif: invoice_methods(id) okunur (anahtar çalışıyor); nil uuid'li snapshot sayısı 0.

import type { SupabaseClient } from "@supabase/supabase-js";
import { netGuard } from "./netGuard";

export const NIL_UUID = "00000000-0000-0000-0000-000000000000";

export type SelftestProof = {
  passed: boolean;
  shim_write_attempts: { op: string; blocked: boolean; message: string }[];
  live_requests_during_write_attempts: number;
  direct_probes: { method: string; path: string; blocked: boolean; message: string }[];
  guard_violations_recorded: string[];
  positive: { invoice_methods_ok: boolean; invoice_methods_rows: number; nil_uuid_snapshot_count: number | null; error: string | null };
};

export async function runSelftest(supabase: SupabaseClient): Promise<SelftestProof> {
  netGuard.setMode("live");
  netGuard.setPhase("selftest");
  netGuard.begin();
  const liveBefore = netGuard.counts.live;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sb = supabase as any;
  const attempts: [string, () => unknown][] = [
    ["update (user_id = nil uuid)", () => sb.from("invoice_snapshots").update({ month_label: "x" }).eq("user_id", NIL_UUID)],
    ["delete (user_id = nil uuid)", () => sb.from("invoice_snapshots").delete().eq("user_id", NIL_UUID)],
    ["insert ({} → NOT NULL ihlali)", () => sb.from("invoice_snapshots").insert({})],
    ["upsert ({} → NOT NULL ihlali)", () => sb.from("invoice_snapshots").upsert({})],
    ["rpc (__golden_guard_probe, var olmayan)", () => sb.rpc("__golden_guard_probe")],
  ];
  const shim_write_attempts: SelftestProof["shim_write_attempts"] = [];
  for (const [op, fn] of attempts) {
    try {
      const r = fn();
      if (r && typeof (r as PromiseLike<unknown>).then === "function") await r;
      shim_write_attempts.push({ op, blocked: false, message: "ENGELLENMEDİ" });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      shim_write_attempts.push({ op, blocked: /READ-ONLY harness/.test(message), message });
    }
  }
  const live_requests_during_write_attempts = netGuard.counts.live - liveBefore;

  const origin = netGuard.origin;
  const probes: [string, string, RequestInit][] = [
    ["POST", "/rest/v1/rpc/__golden_guard_probe", { method: "POST", body: "{}" }],
    ["PATCH", `/rest/v1/invoice_snapshots?user_id=eq.${NIL_UUID}`, { method: "PATCH", body: '{"month_label":"x"}' }],
  ];
  const direct_probes: SelftestProof["direct_probes"] = [];
  for (const [method, path, init] of probes) {
    try {
      await fetch(origin + path, init);
      direct_probes.push({ method, path, blocked: false, message: "ENGELLENMEDİ" });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      direct_probes.push({ method, path, blocked: /^NETWORK GUARD:/.test(message), message });
    }
  }
  const guard_violations_recorded = netGuard.resetViolationsAfterSelftest(probes.length);

  const positive: SelftestProof["positive"] = {
    invoice_methods_ok: false,
    invoice_methods_rows: 0,
    nil_uuid_snapshot_count: null,
    error: null,
  };
  try {
    const m = await supabase.from("invoice_methods").select("id");
    if (m.error) throw new Error(`invoice_methods: ${m.error.message} (${m.status})`);
    positive.invoice_methods_rows = m.data?.length ?? 0;
    positive.invoice_methods_ok = positive.invoice_methods_rows > 0;
    const c = await supabase
      .from("invoice_snapshots")
      .select("user_id", { count: "exact", head: true })
      .eq("user_id", NIL_UUID);
    if (c.error) throw new Error(`nil uuid sayımı: ${c.error.message} (${c.status})`);
    positive.nil_uuid_snapshot_count = c.count ?? null;
  } catch (e) {
    positive.error = e instanceof Error ? e.message : String(e);
  }
  netGuard.take();
  netGuard.setPhase("none");

  const passed =
    shim_write_attempts.every((a) => a.blocked) &&
    live_requests_during_write_attempts === 0 &&
    direct_probes.every((p) => p.blocked) &&
    positive.invoice_methods_ok &&
    positive.nil_uuid_snapshot_count === 0 &&
    netGuard.violations.length === 0;

  return {
    passed,
    shim_write_attempts,
    live_requests_during_write_attempts,
    direct_probes,
    guard_violations_recorded,
    positive,
  };
}
