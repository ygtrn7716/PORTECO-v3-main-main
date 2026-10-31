// scripts/golden-export/main.ts
//
// PortEco V4 · Faz 4 · Adım 1 — V3 altın kasası (SALT OKUNUR) ihracatçısı. Repo kökünden:
//   npx tsx --tsconfig scripts/tsconfig.harness.json scripts/golden-export/main.ts <komut>
// Komutlar: key-status | selftest | export | verify-offline | verify-rerun | acceptance | finalize
//
// Sıra kritik: önce ortam (golden-export anahtarı, DOTENV_CONFIG_PATH) ve ağ bekçisi kurulur,
// SONRA shim (scripts/shims/supabaseService.ts, "@/lib/supabase" takma adı) dinamik import
// edilir — supabase-js fetch'i istemci kurulurken yakalar. Bu dosyanın statik importları V3
// modülü içermez.
// Anahtar hiçbir yere basılmaz/yazılmaz; kök .env okunmaz (yalnız "aynı anahtar mı" karşılaştırması).

import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import dotenv from "dotenv";
import { installNetGuard, netGuard } from "./netGuard";

const LANSMAN_REF = "umckzgfxucdbukbiidbd";
const LANSMAN_ORIGIN = `https://${LANSMAN_REF}.supabase.co`;
const PLACEHOLDER = "PASTE_GOLDEN_EXPORT_SECRET_KEY_HERE";
export const VAULT = "C:\\dev\\porteco-golden\\v3-2026-10-28";
const ROOT = process.cwd();
const ENV_FILE = path.join(ROOT, "scripts", "golden-export", ".env.local");

function die(msg: string): never {
  process.stderr.write(`\n✖ ${msg}\n`);
  process.exit(2);
}

function assertRepoRoot() {
  if (!existsSync(path.join(ROOT, "scripts", "shims", "supabaseService.ts")) || !existsSync(path.join(ROOT, "src", "lib", "invoiceMethods.ts")))
    die("Repo kökünden (PORTECO-v3-main-main) çalıştırın.");
}

function assertVaultPath(dir: string) {
  const abs = path.resolve(dir);
  if (!abs.toLowerCase().startsWith("c:\\dev\\porteco-golden\\")) die(`Kasa yolu beklenen kök altında değil: ${abs}`);
  for (let p = abs; ; ) {
    if (existsSync(path.join(p, ".git"))) die(`Kasa yolu bir git deposunun içinde: ${p}`);
    const up = path.dirname(p);
    if (up === p) break;
    p = up;
  }
}

function keyStatus() {
  if (!existsSync(ENV_FILE)) die(`Anahtar dosyası yok: ${ENV_FILE}`);
  const parsed = dotenv.parse(readFileSync(ENV_FILE));
  const key = parsed.SB_SERVICE_ROLE_KEY ?? "";
  const url = parsed.VITE_SUPABASE_URL ?? "";
  const rootEnv = path.join(ROOT, ".env");
  const rootKey = existsSync(rootEnv) ? dotenv.parse(readFileSync(rootEnv)).SB_SERVICE_ROLE_KEY : undefined;
  return {
    url,
    key,
    url_is_lansman: url === LANSMAN_ORIGIN,
    entered: key !== "" && key !== PLACEHOLDER,
    sb_secret_format: key.startsWith("sb_secret_"),
    differs_from_root_env: rootKey === undefined || rootKey !== key,
  };
}

function setupEnv(mode: "live" | "offline") {
  process.env.DOTENV_CONFIG_QUIET = "true";
  if (mode === "live") {
    const s = keyStatus();
    if (!s.url_is_lansman) die("VITE_SUPABASE_URL ON LANSMAN (umckzgfxucdbukbiidbd) değil.");
    if (!s.entered) die("golden-export anahtarı girilmemiş (yer tutucu duruyor).");
    if (!s.sb_secret_format) die("Anahtar sb_secret_ biçiminde değil.");
    if (!s.differs_from_root_env) die("Anahtar kök .env'deki ile aynı — ayrılmış golden-export anahtarı gerekli.");
    process.env.VITE_SUPABASE_URL = s.url;
    process.env.SB_SERVICE_ROLE_KEY = s.key;
    process.env.DOTENV_CONFIG_PATH = ENV_FILE;
  } else {
    // Çevrimdışı replay: gerçek anahtar YÜKLENMEZ; bekçi canlı ağa izin vermez.
    process.env.VITE_SUPABASE_URL = LANSMAN_ORIGIN;
    process.env.SB_SERVICE_ROLE_KEY = "offline-replay-no-network";
    process.env.DOTENV_CONFIG_PATH = path.join(os.tmpdir(), "golden-export-no-such.env");
  }
}

async function loadShim() {
  const expectKey = process.env.SB_SERVICE_ROLE_KEY;
  installNetGuard(LANSMAN_ORIGIN);
  const mod = await import("@/lib/supabase");
  if (process.env.SB_SERVICE_ROLE_KEY !== expectKey || process.env.VITE_SUPABASE_URL !== LANSMAN_ORIGIN)
    die("Ortam shim yüklenirken değişti — durduruldu.");
  return mod.supabase;
}

function printSelftest(p: import("./selftest").SelftestProof) {
  const out = (s: string) => process.stdout.write(s + "\n");
  out("── Yazma engeli kanıtı (selftest) ──");
  for (const a of p.shim_write_attempts) out(`  ${a.blocked ? "✅ engellendi" : "❌ GEÇTİ"} · shim ${a.op} · ${a.message}`);
  out(`  ${p.live_requests_during_write_attempts === 0 ? "✅" : "❌"} yazma denemeleri sırasında ağa giden istek: ${p.live_requests_during_write_attempts}`);
  for (const d of p.direct_probes) out(`  ${d.blocked ? "✅ engellendi" : "❌ GEÇTİ"} · bekçi ${d.method} ${d.path} · ${d.message}`);
  out(`  ${p.positive.invoice_methods_ok ? "✅" : "❌"} pozitif kontrol: invoice_methods(id) ${p.positive.invoice_methods_rows} satır${p.positive.error ? " · hata: " + p.positive.error : ""}`);
  out(`  ${p.positive.nil_uuid_snapshot_count === 0 ? "✅" : "❌"} nil uuid'li snapshot sayısı: ${p.positive.nil_uuid_snapshot_count}`);
  out(`  SONUÇ: ${p.passed ? "GEÇTİ" : "BAŞARISIZ"}`);
}

async function main() {
  assertRepoRoot();
  const cmd = process.argv[2];
  const t0 = new Date();
  await runCommand(cmd);
  if (cmd && cmd !== "key-status") {
    const { appendTimeline } = await import("./vaultIo");
    appendTimeline(VAULT, cmd, t0, true);
  }
}

async function runCommand(cmd: string | undefined) {
  switch (cmd) {
    case "key-status": {
      const s = keyStatus();
      process.stdout.write(
        `url ON LANSMAN: ${s.url_is_lansman ? "evet" : "HAYIR"} · anahtar girildi: ${s.entered ? "evet" : "hayır"} · sb_secret_ biçimi: ${s.sb_secret_format ? "evet" : "hayır"} · kök .env'den farklı: ${s.differs_from_root_env ? "evet" : "HAYIR"}\n`
      );
      return;
    }
    case "selftest":
    case "export":
    case "verify-rerun": {
      assertVaultPath(VAULT);
      setupEnv("live");
      const supabase = await loadShim();
      netGuard.setMode("live");
      const { runSelftest } = await import("./selftest");
      const proof = await runSelftest(supabase);
      printSelftest(proof);
      const { canonicalJson } = await import("./canonicalJson");
      const cases = await import("./cases");
      if (!proof.passed) die("Selftest başarısız — export yapılmadı.");
      if (cmd === "selftest") {
        cases.writeVaultFile(VAULT, "proof/write-guard.json", canonicalJson({ ...proof, run: "selftest" }));
        return;
      }
      if (cmd === "export") {
        if (existsSync(path.join(VAULT, "cases"))) die(`Kasada cases/ zaten var (${VAULT}) — eski çıktı karışmasın diye export durdu.`);
        cases.writeVaultFile(VAULT, "proof/write-guard.json", canonicalJson({ ...proof, run: "export" }));
        const r = await cases.exportAll(VAULT, proof);
        process.stdout.write(
          `export bitti: ${r.cases.length} vaka yazıldı, ${r.skipped.length} atlandı, ${r.shared.length} paylaşılan dosya · ağ: ${JSON.stringify(r.guard_counts)}\n`
        );
      } else {
        if (!cases.vaultExists(VAULT)) die("Önce export.");
        const r = await cases.verifyRerun(VAULT, proof);
        process.stdout.write(`verify-rerun: ${JSON.stringify(r.tally)} · ağ: ${JSON.stringify(r.guard_counts_run2)}\n`);
      }
      if (netGuard.counts.blocked !== 2 || netGuard.violations.length) die(`Bekçi beklenmeyen engelleme kaydetti: ${netGuard.violations.join(" | ")}`);
      return;
    }
    case "verify-offline": {
      assertVaultPath(VAULT);
      setupEnv("offline");
      await loadShim();
      netGuard.setMode("replay");
      const cases = await import("./cases");
      const r = await cases.verifyOffline(VAULT);
      process.stdout.write(`verify-offline: ${r.cases} vaka · hepsi eşit: ${r.all_equal ? "evet" : "HAYIR"} · başarısız ${r.failures.length} · canlı istek ${r.live_requests}\n`);
      return;
    }
    case "acceptance": {
      assertVaultPath(VAULT);
      const { runAcceptance } = await import("./acceptance");
      await runAcceptance(VAULT, ROOT);
      return;
    }
    case "finalize": {
      assertVaultPath(VAULT);
      const { finalize } = await import("./report");
      await finalize(VAULT, ROOT);
      return;
    }
    default:
      die("Komut: key-status | selftest | export | verify-offline | verify-rerun | acceptance | finalize");
  }
}

main().catch((e) => {
  const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  die(`Durduruldu — ${msg}`);
});
