// scripts/golden-export/acceptance.ts
//
// V3 kabul betiklerinin fixture'larını VERİ olarak dışa aktarır (betiklere dokunmadan):
//   1) Statik çıkarım (TypeScript compiler API) — ANA kaynak: bölümler, girdi çağrıları,
//      her assert'in etiketi / actual ifadesi / beklenen değeri (katlanmış + kaynak metin +
//      tür) / toleransı, bölüm yorumları (kaynak fatura). Stdout 2 haneye yuvarladığı için
//      tam değer ancak kaynaktan alınır. Sabit diziler üzerindeki for-of döngüleri açılır.
//   2) Çalışma zamanı çapraz kontrolü — yalnız DB'siz betikler, repo kökünden alt süreç;
//      shim'li olanlar sahte ortamla (127.0.0.1:1, sahte anahtar, olmayan DOTENV_CONFIG_PATH).
//      Her alt süreçten önce/sonra `git status --porcelain --untracked-files=all`; fark → DUR.
//      Ham stdout saklanmaz; ayrıştırılmış sonuç saklanır.
//   3) Fixture dosyaları: PTF JSON'ları aynen; xlsx'lerden betiklerin okuduğu hücreler
//      (değer + okuma tarifi + kaynak sha256).

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import * as XLSX from "xlsx";
import { canonicalJson, sha256 } from "./canonicalJson";
import { writeVaultFile } from "./vaultIo";

type Script = { file: string; npm: string | null; tsconfig: string | null; run: boolean; requiresDb: boolean; note?: string };

const SCRIPTS: Script[] = [
  { file: "scripts/check-invoice-methods.ts", npm: "check:invoice-methods", tsconfig: null, run: true, requiresDb: false },
  { file: "scripts/check-ges-allocation-modes.ts", npm: "check:ges-modes", tsconfig: null, run: true, requiresDb: false },
  { file: "scripts/check-muhasebe-report.ts", npm: "check:muhasebe", tsconfig: null, run: true, requiresDb: false },
  { file: "scripts/check-dagitim-kendi-veris.ts", npm: "check:dagitim-kv", tsconfig: "scripts/tsconfig.harness.json", run: true, requiresDb: false, note: "shim'i import eder ama sorgu atmaz; sahte ortamla koşulur" },
  { file: "scripts/check-method-override.ts", npm: "check:method-override", tsconfig: "scripts/tsconfig.harness.json", run: true, requiresDb: false, note: "shim'i import eder ama sorgu atmaz; sahte ortamla koşulur" },
  { file: "scripts/compare-meram-m7.ts", npm: "compare:meram-m7", tsconfig: "scripts/tsconfig.harness.json", run: false, requiresDb: true },
  { file: "scripts/compare-osb-m8.ts", npm: "compare:osb-m8", tsconfig: "scripts/tsconfig.harness.json", run: false, requiresDb: true },
  { file: "scripts/compare-dagitim-kv.ts", npm: "compare:dagitim-kv", tsconfig: "scripts/tsconfig.harness.json", run: false, requiresDb: true },
  { file: "scripts/compare-ges-sale-basis.ts", npm: "compare:ges-sale-basis", tsconfig: "scripts/tsconfig.harness.json", run: false, requiresDb: true },
  { file: "scripts/check-invoice-method-snapshots.ts", npm: "check:method-snapshots", tsconfig: null, run: false, requiresDb: true, note: "kabul fixture'ı değil — DB sağlık raporu, sayısal assert yok" },
];

const XLSX_DUMPS = [
  {
    out: "acceptance/fixtures/xlsx-saatlik-mahsuplasma-ornek.json",
    file: "docs/talep-birlestirme/saatlik-mahsuplasma-ornek.xlsx",
    sheet: "Saatlik Mahsup",
    cols: ["A", "B", "C", "D", "G", "I"],
    rows: [2, 1000] as [number, number],
    readers: [{ script: "scripts/check-ges-allocation-modes.ts", lines: [127, 176], section: "S1" }],
  },
  {
    out: "acceptance/fixtures/xlsx-nigde-as-beton-2026-08.json",
    file: "docs/talep-birlestirme/Niğde As Beton.xlsx",
    sheet: "NİĞDE AS BETON",
    cols: ["A", "B", "C", "E", "H", "K"],
    rows: [2, 1200] as [number, number],
    readers: [
      { script: "scripts/check-invoice-methods.ts", lines: [896, 962], section: "F12" },
      { script: "scripts/check-ges-allocation-modes.ts", lines: [601, 650], section: "S8" },
    ],
  },
  {
    out: "acceptance/fixtures/xlsx-meram-asbeton-2026-09.json",
    file: "scripts/fixtures/meram-asbeton-2026-09.xlsx",
    sheet: "Eylül Olması Gereken",
    cols: ["A", "B", "C", "E", "F", "H", "I", "K", "L"],
    rows: [2, 746] as [number, number],
    readers: [{ script: "scripts/check-invoice-methods.ts", lines: [1236, 1300], section: "F14" }],
  },
];

const PTF_FIXTURES = ["scripts/fixtures/ptf-2026-08.json", "scripts/fixtures/ptf-2026-09.json"];

// Aynı tesis-dönem için farklı kaynaklardan gelen beklenen değerler (keşifte bulundu); satırlar
// betik metninde aranarak doğrulanır.
const PROVENANCE_CONFLICTS = [
  { facility: 10128583, period: "2026-09", item: "dagitim.tutar", values: ["105177.42", "105017.26"], note: "Meram Eylül Excel'i (F14) ↔ canlı veri (compare-*)" },
  { facility: 10128583, period: "2026-09", item: "toplam (KDV dahil)", values: ["876211.69", "871763.02"], note: "Meram Eylül Excel'i (F14) ↔ canlı veri (compare-meram-m7)" },
];

// ── Katlama (sabit ifade değerlendirme) ───────────────────────────────────
type FR = { v: unknown; c: boolean }; // c = tamamen katlandı
const EXPR = (n: ts.Node, sf: ts.SourceFile): FR => ({ v: { $expr: clip(n.getText(sf), 400) }, c: false });
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + `…(+${s.length - n})` : s);

class Env {
  vars = new Map<string, FR>();
  constructor(public parent: Env | null = null) {}
  get(k: string): FR | undefined {
    return this.vars.get(k) ?? this.parent?.get(k);
  }
  set(k: string, v: FR) {
    this.vars.set(k, v);
  }
}

function fold(n: ts.Node, env: Env, sf: ts.SourceFile): FR {
  if (ts.isNumericLiteral(n)) return { v: Number(n.text.replace(/_/g, "")), c: true };
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return { v: n.text, c: true };
  if (n.kind === ts.SyntaxKind.TrueKeyword) return { v: true, c: true };
  if (n.kind === ts.SyntaxKind.FalseKeyword) return { v: false, c: true };
  if (n.kind === ts.SyntaxKind.NullKeyword) return { v: null, c: true };
  if (ts.isIdentifier(n)) {
    if (n.text === "undefined") return { v: undefined, c: true };
    if (n.text === "NaN") return { v: NaN, c: true };
    if (n.text === "Infinity") return { v: Infinity, c: true };
    return env.get(n.text) ?? EXPR(n, sf);
  }
  if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isTypeAssertionExpression(n) || ts.isSatisfiesExpression(n))
    return fold(n.expression, env, sf);
  if (ts.isTemplateExpression(n)) {
    let s = n.head.text;
    let c = true;
    for (const span of n.templateSpans) {
      const f = fold(span.expression, env, sf);
      if (!f.c || (typeof f.v === "object" && f.v !== null)) {
        c = false;
        s += "${" + span.expression.getText(sf) + "}";
      } else s += String(f.v);
      s += span.literal.text;
    }
    return { v: s, c };
  }
  if (ts.isPrefixUnaryExpression(n)) {
    const f = fold(n.operand, env, sf);
    if (!f.c) return EXPR(n, sf);
    if (n.operator === ts.SyntaxKind.MinusToken) return { v: -(f.v as number), c: true };
    if (n.operator === ts.SyntaxKind.PlusToken) return { v: +(f.v as number), c: true };
    if (n.operator === ts.SyntaxKind.ExclamationToken) return { v: !f.v, c: true };
    return EXPR(n, sf);
  }
  if (ts.isBinaryExpression(n)) {
    const a = fold(n.left, env, sf);
    const b = fold(n.right, env, sf);
    if (!a.c || !b.c) return EXPR(n, sf);
    const x = a.v as number;
    const y = b.v as number;
    switch (n.operatorToken.kind) {
      case ts.SyntaxKind.PlusToken:
        return { v: (x as unknown as string) + (y as unknown as string), c: true };
      case ts.SyntaxKind.MinusToken:
        return { v: x - y, c: true };
      case ts.SyntaxKind.AsteriskToken:
        return { v: x * y, c: true };
      case ts.SyntaxKind.SlashToken:
        return { v: x / y, c: true };
      case ts.SyntaxKind.AsteriskAsteriskToken:
        return { v: x ** y, c: true };
      case ts.SyntaxKind.QuestionQuestionToken:
        return { v: a.v ?? b.v, c: true };
    }
    return EXPR(n, sf);
  }
  if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) {
    const o = fold(n.expression, env, sf);
    const key = ts.isPropertyAccessExpression(n) ? { v: n.name.text, c: true } : fold(n.argumentExpression, env, sf);
    if (o.v && typeof o.v === "object" && !("$expr" in (o.v as object)) && key.c) {
      const k = key.v as string;
      if (k === "length" && Array.isArray(o.v) && o.c) return { v: o.v.length, c: true };
      if (Object.prototype.hasOwnProperty.call(o.v, k)) {
        const val = (o.v as Record<string, unknown>)[k];
        const isPlaceholder = val && typeof val === "object" && ("$expr" in (val as object) || "$call" in (val as object));
        return { v: val, c: !isPlaceholder && complete(val) };
      }
    }
    return EXPR(n, sf);
  }
  if (ts.isObjectLiteralExpression(n)) {
    const out: Record<string, unknown> = {};
    let c = true;
    for (const p of n.properties) {
      if (ts.isPropertyAssignment(p)) {
        const name = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) || ts.isNumericLiteral(p.name) ? p.name.text : p.name.getText(sf);
        const f = fold(p.initializer, env, sf);
        out[name] = f.v;
        c &&= f.c;
      } else if (ts.isShorthandPropertyAssignment(p)) {
        const f = env.get(p.name.text) ?? EXPR(p.name, sf);
        out[p.name.text] = f.v;
        c &&= f.c;
      } else if (ts.isSpreadAssignment(p)) {
        const f = fold(p.expression, env, sf);
        if (f.v && typeof f.v === "object" && !Array.isArray(f.v) && !("$expr" in (f.v as object))) Object.assign(out, f.v);
        else out[`$spread:${clip(p.expression.getText(sf), 80)}`] = f.v;
        c &&= f.c;
      } else {
        c = false;
      }
    }
    return { v: out, c };
  }
  if (ts.isArrayLiteralExpression(n)) {
    const out: unknown[] = [];
    let c = true;
    for (const e of n.elements) {
      if (ts.isSpreadElement(e)) {
        const f = fold(e.expression, env, sf);
        if (Array.isArray(f.v)) out.push(...f.v);
        else out.push({ $spread: clip(e.expression.getText(sf), 80) });
        c &&= f.c;
      } else {
        const f = fold(e, env, sf);
        out.push(f.v);
        c &&= f.c;
      }
    }
    return { v: out, c };
  }
  if (ts.isCallExpression(n)) {
    const callee = n.expression.getText(sf);
    const args = n.arguments.map((a) => fold(a, env, sf));
    const allNum = args.every((a) => a.c && typeof a.v === "number");
    if (/^Math\.(abs|max|min|round|floor|ceil|pow|sqrt)$/.test(callee) && allNum)
      return { v: (Math as unknown as Record<string, (...x: number[]) => number>)[callee.slice(5)](...(args.map((a) => a.v) as number[])), c: true };
    if (callee === "Number" && args[0]?.c) return { v: Number(args[0].v), c: true };
    if (callee === "Object.entries" && args[0]?.v && typeof args[0].v === "object" && !Array.isArray(args[0].v))
      return { v: Object.entries(args[0].v as object), c: args[0].c };
    return { v: { $call: clip(callee, 120), args: args.map((a) => a.v) }, c: false };
  }
  if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) return { v: { $fn: clip(n.getText(sf), 200) }, c: false };
  return EXPR(n, sf);
}

function complete(v: unknown): boolean {
  if (v === null || typeof v !== "object") return true;
  if ("$expr" in (v as object) || "$call" in (v as object) || "$fn" in (v as object)) return false;
  return Object.values(v as object).every(complete);
}

// ── Statik çıkarım ───────────────────────────────────────────────────────
type Check = {
  line: number;
  helper: string;
  label: { src: string; value: unknown };
  actual_src: string | null;
  expected: { src: string | null; value: unknown; kind: string };
  tolerance: { src: string | null; value: unknown; source: string } | null;
  context: string[];
};
type Call = { line: number; callee: string; args: { src: string; value: unknown; complete: boolean }[] };
type Section = { index: number; title: string; line: number; source_range: [number, number] | null; iteration: unknown; comments: string[]; source_hints: string[]; checks: Check[]; calls: Call[] };

type Helper = { name: string; line: number; params: string[]; tolDefault: FR | null; fixedTol: number | null };

function extractStatic(file: string, text: string) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const helpers = new Map<string, Helper>();
  const importedFns = new Set<string>();
  const imports: { from: string; names: string[] }[] = [];
  const builders: { name: string; line: number; src: string }[] = [];
  const constants: Record<string, unknown> = {};
  const sections: Section[] = [];
  const headerLines: number[] = [];

  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const from = st.moduleSpecifier.text;
      const names: string[] = [];
      const nb = st.importClause?.namedBindings;
      if (nb && ts.isNamedImports(nb))
        for (const el of nb.elements) {
          if (el.isTypeOnly || st.importClause?.isTypeOnly) continue;
          names.push(el.name.text);
          if (from.startsWith("../src") || from.startsWith("@/")) importedFns.add(el.name.text);
        }
      if (st.importClause?.name) names.push(st.importClause.name.text);
      imports.push({ from, names });
    }
  }

  const comments: { line: number; text: string }[] = [];
  text.split(/\r?\n/).forEach((l, i) => {
    const t = l.trim();
    if (t.startsWith("//")) comments.push({ line: i + 1, text: t.replace(/^\/\/\s?/, "") });
  });

  const registerHelper = (name: string, params: readonly ts.ParameterDeclaration[], body: ts.Node | undefined, line: number, env: Env) => {
    const ps = params.map((p) => p.name.getText(sf));
    const tolP = params[3];
    const tolDefault = tolP?.initializer ? fold(tolP.initializer, env, sf) : null;
    let fixedTol: number | null = null;
    if (!tolP && body) {
      const m = body.getText(sf).match(/<=\s*([0-9.]+e-?\d+|[0-9.]+)/);
      if (m) fixedTol = Number(m[1]);
    }
    helpers.set(name, { name, line, params: ps, tolDefault, fixedTol });
  };
  const isHelperName = (s: string) => /^assert/.test(s) || s === "check" || s === "chk";

  let cur: Section = { index: 0, title: "(giriş)", line: 1, source_range: null, iteration: null, comments: [], source_hints: [], checks: [], calls: [] };
  sections.push(cur);
  const newSection = (title: string, line: number, iteration: unknown) => {
    cur = { index: sections.length, title, line, source_range: null, iteration, comments: [], source_hints: [], checks: [], calls: [] };
    sections.push(cur);
    if (!headerLines.includes(line)) headerLines.push(line);
  };

  const kindOf = (n: ts.Node, f: FR, env: Env): string => {
    let x = n;
    while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isNonNullExpression(x)) x = x.expression;
    if (ts.isNumericLiteral(x) || (ts.isPrefixUnaryExpression(x) && ts.isNumericLiteral(x.operand))) return "literal";
    if (!f.c || typeof f.v !== "number") return "derived";
    if (ts.isIdentifier(x)) return "const";
    if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x)) return "table";
    if (ts.isBinaryExpression(x)) return "arith";
    void env;
    return "folded";
  };

  const recordCheck = (call: ts.CallExpression, helper: string, env: Env, ctx: string[]) => {
    const h = helpers.get(helper);
    const a = call.arguments;
    const lab = a[0] ? fold(a[0], env, sf) : { v: null, c: false };
    const twoArg = (h?.params.length ?? a.length) <= 2;
    let expected: Check["expected"];
    let tolerance: Check["tolerance"] = null;
    if (twoArg) {
      expected = { src: a[1]?.getText(sf) ?? null, value: true, kind: "boolean" };
    } else {
      const ef = a[2] ? fold(a[2], env, sf) : { v: null, c: false };
      expected = { src: a[2] ? clip(a[2].getText(sf), 400) : null, value: ef.c ? ef.v : null, kind: a[2] ? kindOf(a[2], ef, env) : "none" };
      if (a[3]) {
        const tf = fold(a[3], env, sf);
        tolerance = { src: a[3].getText(sf), value: tf.c ? tf.v : null, source: "arg" };
      } else if (h?.tolDefault) tolerance = { src: null, value: h.tolDefault.c ? h.tolDefault.v : null, source: "helper default" };
      else if (h?.fixedTol != null) tolerance = { src: null, value: h.fixedTol, source: "helper body" };
    }
    cur.checks.push({
      line: lineOf(call),
      helper,
      label: { src: clip(a[0]?.getText(sf) ?? "", 300), value: lab.v },
      actual_src: twoArg ? null : a[1] ? clip(a[1].getText(sf), 300) : null,
      expected,
      tolerance,
      context: [...ctx],
    });
  };

  const isHeader = (s: unknown) => typeof s === "string" && (/^\n?── /.test(s) || /^\n\s*▸ /.test(s) || /^\n=== /.test(s));

  const visitExpr = (n: ts.Node, env: Env, ctx: string[]) => {
    if (ts.isCallExpression(n)) {
      const callee = n.expression.getText(sf);
      if (callee === "console.log" && n.arguments[0]) {
        const f = fold(n.arguments[0], env, sf);
        if (isHeader(f.v)) {
          newSection(String(f.v).trim(), lineOf(n), env.get("$iter")?.v ?? null);
          return;
        }
        const t = n.arguments[0].getText(sf);
        // failures'a bakan satır betik sonu özetidir, kontrol değil.
        if (/✅/.test(t) && /❌/.test(t) && !/beklenen/.test(t) && !/failures/.test(t)) {
          const cond = t.match(/\$\{\s*([^?]+?)\s*\?\s*"✅"/)?.[1] ?? null;
          cur.checks.push({
            line: lineOf(n),
            helper: "inline ✅/❌",
            label: { src: clip(t, 300), value: f.v },
            actual_src: null,
            expected: { src: cond, value: true, kind: "boolean" },
            tolerance: null,
            context: [...ctx],
          });
          return;
        }
      }
      // Konsol argümanlarına inilmez (biçimlendirme çağrıları girdi değildir).
      if (callee.startsWith("console.")) return;
      const base = ts.isIdentifier(n.expression) ? n.expression.text : null;
      if (base && (helpers.has(base) || (isHelperName(base) && n.arguments.length >= 2))) {
        recordCheck(n, base, env, ctx);
        // actual argümanındaki motor çağrıları da girdi olarak kaydedilir.
        for (const a of n.arguments.slice(1)) visitExpr(a, env, ctx);
        return;
      }
      // X.push(objLit) → sabit dizinin katlanmış değerine ekle (muhasebe senaryoları).
      if (ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "push" && ts.isIdentifier(n.expression.expression)) {
        const arr = env.get(n.expression.expression.text);
        if (arr && Array.isArray(arr.v)) {
          for (const a of n.arguments) {
            const f = fold(a, env, sf);
            (arr.v as unknown[]).push(f.v);
            if (!f.c) arr.c = false;
          }
        }
      }
      const name = base ?? (ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : null);
      if (name && (importedFns.has(name) || builders.some((b) => b.name === name) || env.get(`$builder:${name}`))) {
        cur.calls.push({
          line: lineOf(n),
          callee: clip(callee, 120),
          args: n.arguments.map((a) => {
            const f = fold(a, env, sf);
            return { src: clip(a.getText(sf), 2000), value: f.v, complete: f.c };
          }),
        });
      }
    }
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) {
      const body = n.body;
      if (ts.isBlock(body)) walk(body.statements, new Env(env), [...ctx, "fonksiyon gövdesi (çağrı başına çalışır)"]);
      else visitExpr(body, new Env(env), [...ctx, "fonksiyon gövdesi (çağrı başına çalışır)"]);
      return;
    }
    ts.forEachChild(n, (ch) => visitExpr(ch, env, ctx));
  };

  const bindPattern = (name: ts.BindingName, value: FR, env: Env) => {
    if (ts.isIdentifier(name)) env.set(name.text, value);
    else if (ts.isArrayBindingPattern(name)) {
      name.elements.forEach((el, i) => {
        if (ts.isBindingElement(el)) bindPattern(el.name, { v: Array.isArray(value.v) ? value.v[i] : undefined, c: value.c }, env);
      });
    } else if (ts.isObjectBindingPattern(name)) {
      for (const el of name.elements) {
        const key = (el.propertyName ?? el.name).getText(sf);
        const v = value.v && typeof value.v === "object" ? (value.v as Record<string, unknown>)[key] : undefined;
        bindPattern(el.name, { v, c: value.c && complete(v) }, env);
      }
    }
  };

  const walk = (stmts: readonly ts.Statement[], env: Env, ctx: string[], topLevel = false) => {
    for (const st of stmts) {
      if (ts.isFunctionDeclaration(st) && st.name) {
        if (isHelperName(st.name.text)) registerHelper(st.name.text, st.parameters, st.body, lineOf(st), env);
        else {
          builders.push({ name: st.name.text, line: lineOf(st), src: clip(st.getText(sf), 4000) });
          if (st.body) walk(st.body.statements, new Env(env), [...ctx, `fonksiyon ${st.name.text} (çağrı başına çalışır)`]);
        }
        continue;
      }
      if (ts.isVariableStatement(st)) {
        // Yalnız const katlanır: let/var döngüde değişir (ör. `let N = 0` → Σ), sabit sayılamaz.
        const isConst = (st.declarationList.flags & ts.NodeFlags.Const) !== 0;
        for (const d of st.declarationList.declarations) {
          if (!d.initializer) continue;
          const init = d.initializer;
          if (ts.isIdentifier(d.name) && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
            const nm = d.name.text;
            if (isHelperName(nm)) {
              registerHelper(nm, init.parameters, init.body, lineOf(d), env);
              continue;
            }
            env.set(`$builder:${nm}`, { v: true, c: true });
            if (topLevel) builders.push({ name: nm, line: lineOf(d), src: clip(d.getText(sf), 4000) });
            visitExpr(init, env, ctx);
            env.set(nm, { v: { $fn: clip(init.getText(sf), 200) }, c: false });
            continue;
          }
          visitExpr(init, env, ctx);
          const f = isConst ? fold(init, env, sf) : { v: { $expr: `let ${clip(d.name.getText(sf), 60)}` }, c: false };
          bindPattern(d.name, f, env);
          if (topLevel && ts.isIdentifier(d.name) && (f.c || (f.v && typeof f.v === "object" && !("$call" in (f.v as object)) && !("$expr" in (f.v as object)))))
            constants[d.name.text] = f.v;
        }
        continue;
      }
      if (ts.isExpressionStatement(st)) {
        visitExpr(st.expression, env, ctx);
        continue;
      }
      if (ts.isBlock(st)) {
        walk(st.statements, new Env(env), ctx);
        continue;
      }
      if (ts.isIfStatement(st)) {
        visitExpr(st.expression, env, ctx);
        const cond = clip(st.expression.getText(sf), 160);
        walk(ts.isBlock(st.thenStatement) ? st.thenStatement.statements : [st.thenStatement], new Env(env), [...ctx, `if (${cond})`]);
        if (st.elseStatement)
          walk(ts.isBlock(st.elseStatement) ? st.elseStatement.statements : [st.elseStatement], new Env(env), [...ctx, `else (${cond})`]);
        continue;
      }
      if (ts.isForOfStatement(st)) {
        const it = fold(st.expression, env, sf);
        const decl = ts.isVariableDeclarationList(st.initializer) ? st.initializer.declarations[0] : null;
        const bodyStmts = ts.isBlock(st.statement) ? st.statement.statements : [st.statement];
        if (decl && Array.isArray(it.v) && !(it.v as unknown[]).some((x) => x && typeof x === "object" && "$spread" in (x as object))) {
          (it.v as unknown[]).forEach((el, i) => {
            const e2 = new Env(env);
            bindPattern(decl.name, { v: el, c: complete(el) }, e2);
            const iterInfo = { var: decl.name.getText(sf), index: i, of: clip(st.expression.getText(sf), 80), serno: (el as Record<string, unknown>)?.serno ?? null };
            e2.set("$iter", { v: iterInfo, c: true });
            walk(bodyStmts, e2, [...ctx, `for ${iterInfo.var} of ${iterInfo.of} [${i}]`]);
          });
        } else walk(bodyStmts, new Env(env), [...ctx, `for-of (açılamadı: ${clip(st.expression.getText(sf), 80)})`]);
        continue;
      }
      if (ts.isForStatement(st) || ts.isWhileStatement(st) || ts.isForInStatement(st)) {
        walk(ts.isBlock(st.statement) ? st.statement.statements : [st.statement], new Env(env), [...ctx, "döngü (çalışma zamanında tekrarlanır)"]);
        continue;
      }
      if (ts.isTryStatement(st)) {
        walk(st.tryBlock.statements, new Env(env), ctx);
        if (st.catchClause) walk(st.catchClause.block.statements, new Env(env), [...ctx, "catch"]);
        if (st.finallyBlock) walk(st.finallyBlock.statements, new Env(env), ctx);
        continue;
      }
      ts.forEachChild(st, (ch) => visitExpr(ch, env, ctx));
    }
  };

  walk(sf.statements, new Env(), [], true);

  // Bölüm kaynak aralıkları + yorumlar (başlıktan önceki 12 satır dahil).
  const sortedHeaders = [...headerLines].sort((a, b) => a - b);
  const totalLines = text.split(/\r?\n/).length;
  for (const s of sections) {
    if (s.index === 0) {
      s.source_range = [1, (sortedHeaders[0] ?? totalLines + 1) - 1];
      continue;
    }
    const next = sortedHeaders.find((l) => l > s.line) ?? totalLines + 1;
    s.source_range = [s.line, next - 1];
    const prevHeader = [...sortedHeaders].reverse().find((l) => l < s.line) ?? 0;
    const from = Math.max(prevHeader + 1, s.line - 12);
    s.comments = comments.filter((c) => c.line >= from && c.line < next).map((c) => `${c.line}: ${c.text}`);
    s.source_hints = s.comments.filter((c) => /fatura|excel|xlsx|pdf|mep\d|bildirim|canlı|spec|golden|kuruş|teyit/i.test(c));
  }

  const checks = sections.flatMap((s) => s.checks);
  return {
    imports,
    helpers: [...helpers.values()].map((h) => ({ name: h.name, line: h.line, params: h.params, tolerance_default: h.tolDefault?.v ?? null, tolerance_fixed: h.fixedTol })),
    builders,
    constants,
    sections: sections.filter((s) => s.index > 0 || s.checks.length || s.calls.length),
    totals: {
      sections_with_header: sections.length - 1,
      checks: checks.length,
      checks_expected_folded: checks.filter((c) => c.expected.kind !== "boolean" && c.expected.kind !== "derived" && c.expected.kind !== "none").length,
      checks_expected_derived: checks.filter((c) => c.expected.kind === "derived").length,
      checks_boolean: checks.filter((c) => c.expected.kind === "boolean").length,
      checks_in_functions: checks.filter((c) => c.context.some((x) => x.startsWith("fonksiyon"))).length,
    },
  };
}

// ── Çalışma zamanı ───────────────────────────────────────────────────────
function gitStatus(root: string): string {
  return execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: root, encoding: "utf8" });
}

const parseNum = (s: string): number | null => {
  const t = s.trim();
  const n = t.includes(",") ? Number(t.replace(/\./g, "").replace(",", ".")) : Number(t);
  return Number.isFinite(n) ? n : null;
};

function runScript(s: Script, root: string) {
  const before = gitStatus(root);
  const cli = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
  const args = [cli, ...(s.tsconfig ? ["--tsconfig", s.tsconfig] : []), s.file];
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.SB_SERVICE_ROLE_KEY;
  delete env.VITE_SUPABASE_URL;
  delete env.VITE_SUPABASE_ANON_KEY;
  Object.assign(env, {
    VITE_SUPABASE_URL: "http://127.0.0.1:1",
    SB_SERVICE_ROLE_KEY: "dummy-no-network",
    DOTENV_CONFIG_PATH: path.join(os.tmpdir(), "golden-export-no-such.env"),
    DOTENV_CONFIG_QUIET: "true",
    FORCE_COLOR: "0",
    NO_COLOR: "1",
  });
  const t0 = Date.now();
  const r = spawnSync(process.execPath, args, { cwd: root, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 10 * 60 * 1000 });
  const ms = Date.now() - t0;
  const after = gitStatus(root);
  if (before !== after) throw new Error(`REPO DEĞİŞTİ — ${s.file} koşusundan sonra git status farklı:\nönce:\n${before}\nsonra:\n${after}`);

  const lines = (r.stdout ?? "").split(/\r?\n/);
  const headers: string[] = [];
  const checks: { label: string; ok: boolean; actual: number | null; expected: number | null; tol: number | null; section: number }[] = [];
  for (const raw of lines) {
    const t = raw.trim();
    if (/^(── |▸ |=== )/.test(t)) {
      headers.push(t);
      continue;
    }
    // Betik sonu özet satırı ("✅ TÜM … GEÇTİ") kontrol değildir.
    if (/TÜM .*GEÇTİ|ASSERTION BAŞARISIZ|TEST BAŞARISIZ|kontrol başarısız/.test(t)) continue;
    const m = t.match(/^(✅|❌)\s(.*)$/);
    if (!m) continue;
    const ok = m[1] === "✅";
    const body = m[2];
    // tr-TR tutarlar virgül içerir ("1.234,56") → beklenen değer tembel eşleşir, sağdan çapalanır.
    const v = body.match(/^(.*?)\s+=\s+(\S+)\s+\(beklenen (.+?)(?:, Δ ([^,)]+))?(?:, tol ±([^)]+))?\)\s*$/);
    if (v) checks.push({ label: v[1].trim(), ok, actual: parseNum(v[2]), expected: parseNum(v[3]), tol: v[5] ? Number(v[5]) : null, section: headers.length });
    else checks.push({ label: body.trim(), ok, actual: null, expected: null, tol: null, section: headers.length });
  }
  return {
    exit_code: r.status,
    signal: r.signal ?? null,
    stderr_lines: (r.stderr ?? "").split(/\r?\n/).filter((x) => x.trim()).length,
    headers: headers.length,
    checks_total: checks.length,
    checks_pass: checks.filter((c) => c.ok).length,
    checks_fail: checks.filter((c) => !c.ok).length,
    failed_labels: checks.filter((c) => !c.ok).map((c) => c.label),
    parsed_checks: checks,
    _ms: ms,
    git_status_unchanged: true,
  };
}

/** Basılan beklenen ↔ statik değer: (bölüm sırası, etiket, bölüm içi tekrar sırası) ile eşlenir.
 *  Statik bölüm sırası = çalışma zamanı başlık sırası (sabit diziler üzerindeki döngüler açıldığı için). */
function crossCheck(sections: Section[], rt: ReturnType<typeof runScript>) {
  const byKey = new Map<string, Check[]>();
  for (const s of sections)
    for (const c of s.checks) {
      const k = typeof c.label.value === "string" ? `${s.index}|${c.label.value.trim()}` : null;
      if (k) byKey.set(k, [...(byKey.get(k) ?? []), c]);
    }
  const seen = new Map<string, number>();
  let matched = 0;
  let unmatched = 0;
  const mismatches: unknown[] = [];
  for (const r of rt.parsed_checks) {
    const k = `${r.section}|${r.label}`;
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    if (r.expected == null) continue;
    const st = byKey.get(k)?.[n];
    if (!st || typeof st.expected.value !== "number") {
      unmatched++;
      continue;
    }
    // Basılan beklenen değer en az 2 haneye yuvarlı → ±0,005.
    if (Math.abs(st.expected.value - r.expected) <= 0.005 + 1e-9) matched++;
    else mismatches.push({ section: r.section, label: r.label, printed_expected: r.expected, static: { line: st.line, value: st.expected.value, src: st.expected.src } });
  }
  return {
    runtime_checks_with_expected: rt.parsed_checks.filter((c) => c.expected != null).length,
    matched_static_value: matched,
    mismatches,
    unmatched_runtime: unmatched,
    note: "unmatched = beklenen değeri çalışma zamanında türetilen (statik katlanamayan) kontroller",
  };
}

// ── xlsx hücre dökümü ─────────────────────────────────────────────────────
const SAFE_TEXT = /^[\d\s.,:/\-]+$/;

function dumpXlsx(root: string, spec: (typeof XLSX_DUMPS)[number]) {
  const abs = path.join(root, spec.file);
  const buf = readFileSync(abs);
  const wb = XLSX.read(buf, { type: "buffer", cellDates: false });
  const ws = wb.Sheets[spec.sheet] as Record<string, { t?: string; v?: unknown; f?: string }> | undefined;
  if (!ws) throw new Error(`${spec.file}: sayfa yok: ${spec.sheet}`);
  const cells: Record<string, [number, unknown, string][]> = {};
  let masked = 0;
  for (const c of spec.cols) {
    const out: [number, unknown, string][] = [];
    for (let r = spec.rows[0]; r <= spec.rows[1]; r++) {
      const cell = ws[c + r];
      if (!cell) continue;
      let v = cell.v;
      if (typeof v === "string" && !SAFE_TEXT.test(v)) {
        v = `[metin len=${v.length}]`;
        masked++;
      }
      out.push([r, v, (cell.t ?? "") + (cell.f ? "=" : "")]);
    }
    cells[c] = out;
  }
  const readers = spec.readers.map((rd) => {
    const lines = readFileSync(path.join(root, rd.script), "utf8").split(/\r?\n/);
    return { ...rd, src: lines.slice(rd.lines[0] - 1, rd.lines[1]).join("\n") };
  });
  return {
    format: "porteco-golden/v3-fixture-xlsx/1",
    source_file: spec.file,
    source_sha256: sha256(buf),
    source_bytes: buf.length,
    sheet: spec.sheet,
    sheets_in_workbook: wb.SheetNames,
    columns: spec.cols,
    row_range: spec.rows,
    cell_format: "[satır, değer, tip(+'=' formül hücresi; değer önbellekteki sonuç)]",
    masked_text_cells: masked,
    readers,
    cells,
  };
}

function grepLines(root: string, needle: string): string[] {
  const hits: string[] = [];
  for (const s of SCRIPTS) {
    readFileSync(path.join(root, s.file), "utf8")
      .split(/\r?\n/)
      .forEach((l, i) => {
        if (l.includes(needle)) hits.push(`${s.file}:${i + 1}`);
      });
  }
  return hits;
}

// ── Ana akış ─────────────────────────────────────────────────────────────
export async function runAcceptance(vaultDir: string, root: string) {
  const say = (s: string) => process.stdout.write(s + "\n");
  const index: Record<string, unknown>[] = [];
  const integrity: { script: string; git_status_unchanged: boolean }[] = [];
  for (const s of SCRIPTS) {
    const text = readFileSync(path.join(root, s.file), "utf8");
    const st = extractStatic(s.file, text);
    let runtime: (ReturnType<typeof runScript> & { cross_check?: unknown }) | null = null;
    if (s.run) {
      say(`  koşuluyor: ${s.file}`);
      runtime = runScript(s, root);
      integrity.push({ script: s.file, git_status_unchanged: true });
      runtime.cross_check = crossCheck(st.sections, runtime);
    }
    const out = {
      format: "porteco-golden/v3-acceptance/1",
      script: s.file,
      script_sha256: sha256(text),
      script_lines: text.split(/\r?\n/).length,
      npm_script: s.npm,
      tsconfig: s.tsconfig,
      requires_db: s.requiresDb,
      ran: s.run,
      note: s.note ?? (s.requiresDb ? "DB'ye bağlanır — koşulmadı; yalnız statik sabit tablolar" : null),
      static: st,
      // Süre (_ms) belirlenimsiz olduğu için kasaya yazılmaz.
      runtime: runtime ? { ...runtime, _ms: undefined } : null,
    };
    const rel = `acceptance/${path.basename(s.file, ".ts")}.json`;
    writeVaultFile(vaultDir, rel, canonicalJson(out));
    index.push({
      script: s.file,
      file: rel,
      ran: s.run,
      requires_db: s.requiresDb,
      static_totals: st.totals,
      runtime: runtime
        ? {
            exit_code: runtime.exit_code,
            headers: runtime.headers,
            checks_total: runtime.checks_total,
            checks_pass: runtime.checks_pass,
            checks_fail: runtime.checks_fail,
            cross_check: runtime.cross_check,
          }
        : null,
    });
    say(`  ${s.file}: statik ${st.totals.checks} kontrol, ${st.totals.sections_with_header} başlık${runtime ? ` · koşu çıkış ${runtime.exit_code}, ${runtime.headers} başlık, ${runtime.checks_pass}/${runtime.checks_total} geçti` : ""}`);
  }

  const fixtures: Record<string, unknown>[] = [];
  for (const f of PTF_FIXTURES) {
    const rel = `acceptance/fixtures/${path.basename(f)}`;
    mkdirSync(path.join(vaultDir, "acceptance", "fixtures"), { recursive: true });
    copyFileSync(path.join(root, f), path.join(vaultDir, rel));
    fixtures.push({ file: rel, source: f, source_sha256: sha256(readFileSync(path.join(root, f))), copied_verbatim: true });
  }
  for (const d of XLSX_DUMPS) {
    if (!existsSync(path.join(root, d.file))) {
      fixtures.push({ file: null, source: d.file, error: "kaynak dosya yok" });
      continue;
    }
    const dump = dumpXlsx(root, d);
    writeVaultFile(vaultDir, d.out, canonicalJson(dump));
    fixtures.push({ file: d.out, source: d.file, source_sha256: dump.source_sha256, sheet: d.sheet, masked_text_cells: dump.masked_text_cells });
  }

  const provenance = PROVENANCE_CONFLICTS.map((p) => ({ ...p, where: Object.fromEntries(p.values.map((v) => [v, grepLines(root, v)])) }));

  writeVaultFile(
    vaultDir,
    "acceptance/index.json",
    canonicalJson({
      format: "porteco-golden/v3-acceptance-index/1",
      scripts: index,
      fixtures,
      provenance_conflicts: provenance,
      repo_integrity: integrity,
      method: "statik: TypeScript compiler API (kaynak = gerçek değer); çalışma zamanı: yalnız DB'siz betikler, alt süreç, sahte ortam; her koşu öncesi/sonrası git status karşılaştırıldı",
    })
  );
  say(`acceptance bitti: ${index.length} betik, ${fixtures.length} fixture`);
}
