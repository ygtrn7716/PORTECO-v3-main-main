// scripts/golden-export/vaultIo.ts
// Kasaya yazım (V3 modülü import etmez — acceptance/finalize shim'siz çalışır).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export function writeVaultFile(vaultDir: string, rel: string, text: string) {
  const full = path.join(vaultDir, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, text, { encoding: "utf8" });
}

/** Adım zamanları — determinizm karşılaştırmasına giren dosyaların DIŞINDA tutulur. */
export function appendTimeline(vaultDir: string, step: string, startedAt: Date, ok: boolean) {
  const rel = "proof/timeline.json";
  const full = path.join(vaultDir, rel);
  const arr: unknown[] = existsSync(full) ? JSON.parse(readFileSync(full, "utf8")) : [];
  arr.push({ step, started_at: startedAt.toISOString(), finished_at: new Date().toISOString(), ok });
  writeVaultFile(vaultDir, rel, JSON.stringify(arr, null, 1) + "\n");
}
