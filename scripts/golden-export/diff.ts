// scripts/golden-export/diff.ts
//
// Saklı snapshot ↔ V3'ün bugünkü yeniden hesabı arasındaki fark (kayıt amaçlı; hiçbir şey
// düzeltilmez):
//   • columns: saklı satır vs buildInvoiceSnapshotPayload(snapshotParamsFromEngine(...)) —
//     yalnız payload'daki anahtarlar (writer'ın dokunmadığı kolon kıyaslanmaz;
//     compare-meram-m7.ts:185-226 deseni)
//   • items: kalem anahtarları (docs/v3/kalem-metot-matrisi.md §2). Saklı değer kolondan;
//     kolonu olmayan kalemde V3 replay'inden (buildSnapshotBreakdown, saklı girdilerle).
//     Her kalemde üç değer: saklı · replay · yeniden.
//   • likely_cause: girdi kolonlarındaki farklardan sıralı kurallar (S-xx eşlemesiyle).

type Num = number | null;
type Row = Record<string, unknown>;

export type DiffClass = "exact" | "null_zero" | "fp" | "unstamped" | "kurus" | "diff" | "changed" | "missing";

const FP = 1e-6;
const KURUS = 0.01;

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const toNum = (x: unknown): Num => (x == null ? null : isNum(Number(x)) ? Number(x) : null);

/** a = saklı, b = yeniden. Saklıda null: kolon yazım anında yoktu/doldurulmadı (damgasız) —
 *  değer farkı sayılmaz: yeniden 0/false ise "null_zero", başka değerse "unstamped". */
function classify(a: unknown, b: unknown): { cls: DiffClass; delta: Num } {
  if (a == null && b == null) return { cls: "exact", delta: null };
  if (a == null) return { cls: b === 0 || b === false ? "null_zero" : "unstamped", delta: null };
  if (b == null) return { cls: "missing", delta: null };
  if (typeof a === "number" && typeof b === "number") {
    if (Object.is(a, b) || a === b) return { cls: "exact", delta: 0 };
    const d = b - a;
    const ad = Math.abs(d);
    return { cls: ad <= FP ? "fp" : ad <= KURUS ? "kurus" : "diff", delta: d };
  }
  return { cls: a === b ? "exact" : "changed", delta: null };
}

/** Breakdown → kalem değerleri (MethodInvoiceBreakdown alan adları). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function itemsFromBreakdown(b: any): Record<string, Num> {
  if (!b) return {};
  const o = b.osb;
  return {
    "enerji.tutar": toNum(b.energyCharge),
    "enerji.net_tutar": toNum(b.netEnergyCharge),
    "enerji.gomulu_yek": toNum(b.yekGomuluTutar),
    "trafo.tutar": toNum(b.trafoCharge),
    "dagitim.tutar": toNum(b.distributionCharge),
    "dagitim.indirim": toNum(b.distributionAdjustment),
    "yek.tutar": toNum(b.yekTahminiCharge),
    "yek_farki.tutar": toNum(b.yekFarkiCharge ?? o?.yekdemFiyatFarki),
    "muhtelif2.dagitim": toNum(b.muhtelif2Dagitim),
    "muhtelif2.mahsup_kredisi": toNum(b.muhtelif2MahsupKredisi),
    "meram.satir2": toNum(b.meram?.satir2),
    "veris_mahsup.tutar": toNum(b.verisMahsupBedeli),
    "btv.tutar": toNum(b.btvCharge),
    "guc.tutar": isNum(b.powerBaseCharge) && isNum(b.powerExcessCharge) ? b.powerBaseCharge + b.powerExcessCharge : null,
    "reaktif.tutar": toNum(b.reactivePenaltyCharge),
    "osb.iletim": toNum(o?.iletim),
    "osb.dagitim": toNum(o?.osbDagitim),
    "osb.cekis": toNum(o?.cekis),
    "osb.veris_dagitim": toNum(o?.verisDagitim),
    "ara_toplam.tutar": toNum(b.subtotalBeforeVat),
    "kdv.tutar": toNum(b.vatCharge),
    "toplam.tutar": toNum(b.totalInvoice),
    "ges_satis.kwh": toNum(b.verisFazlaKwh),
    "ges_satis.brut": toNum(b.verisFazlaBedeli),
    "medas_veris.bedeli": toNum(b.dagitimKendiVeris?.medasBedeli),
    "tredas_ges_dagitim.tutar": toNum(b.tredasGesDagitim?.tutar),
  };
}

/** Kalem → saklı kolon (kolonu olmayan kalem replay'den okunur). */
const ITEM_COLUMN: Partial<Record<string, (r: Row) => Num>> = {
  "enerji.tutar": (r) => toNum(r.energy_charge),
  "trafo.tutar": (r) => toNum(r.trafo_charge),
  "dagitim.tutar": (r) => toNum(r.distribution_charge),
  "dagitim.indirim": (r) => toNum(r.distribution_adjustment),
  "btv.tutar": (r) => toNum(r.btv_charge),
  "guc.tutar": (r) => {
    const a = toNum(r.power_base_charge);
    const b = toNum(r.power_excess_charge);
    return a == null && b == null ? null : (a ?? 0) + (b ?? 0);
  },
  "reaktif.tutar": (r) => toNum(r.reactive_penalty_charge),
  "ara_toplam.tutar": (r) => toNum(r.subtotal_before_vat),
  "kdv.tutar": (r) => toNum(r.vat_charge),
  "toplam.tutar": (r) => toNum(r.total_invoice),
  "medas_veris.bedeli": (r) => toNum(r.medas_veris_bedeli),
  "enerji.gomulu_yekdem": (r) => toNum(r.embedded_yekdem_adder),
  "yekdem_mahsup.tutar": (r) => toNum(r.yekdem_mahsup),
  "diger_degerler.tutar": (r) => toNum(r.diger_degerler),
  "odenecek.tutar": (r) => toNum(r.total_with_mahsup),
};

/** Kesim anında damgalanan GİRDİ kolonları (neden tespiti). */
const INPUT_COLUMNS = [
  "invoice_method", "invoice_from", "total_consumption_kwh", "total_production_kwh", "net_positive_draw_kwh",
  "net_excess_feed_kwh", "allocated_ges_kwh", "unit_price_energy", "unit_price_adjustment", "unit_price_distribution",
  "btv_rate", "vat_rate", "tariff_type", "power_price", "power_excess_price", "perakende_enerji_bedeli",
  "contract_power_kw", "month_final_demand_kw", "has_demand_data", "trafo_degeri", "usd_kur", "on_yil", "lisansli_satis",
  "kbk", "w_pos", "w_mahsup", "yekdem_tahmini", "prev_sum_pos", "prev_yekdem_tahmini", "prev_yekdem_gerceklesen",
  "mahsuplasma_unit_price", "diger_degerler", "reactive_ri_percent", "reactive_rc_percent", "own_gn_kwh",
  "trafo_kaybi_saatlik", "trafo_kaybi_kwh", "yekdem_gddk", "yekdem_is_final", "monthly_yekdem", "monthly_ptf",
  "dagitim_kendi_veris", "medas_veris_birim", "ges_satis_dagitim_bedeli", "ges_sale_dist_basis",
];

export type CaseDiff = {
  columns: { col: string; stored: unknown; recomputed: unknown; delta: Num; class: DiffClass }[];
  items: {
    key: string;
    stored: Num;
    stored_source: "column" | "replay" | "none";
    replay: Num;
    recomputed: Num;
    delta: Num;
    class: DiffClass;
  }[];
  /** Gerçek değer farkı olan girdi kolonları (saklıda null olanlar hariç). */
  inputs_changed: { col: string; stored: unknown; recomputed: unknown; delta: Num; class: DiffClass }[];
  /** Saklıda null olan (yazım anında damgalanmamış) girdi kolonları. */
  unstamped_inputs: { col: string; recomputed: unknown; class: DiffClass }[];
  likely_cause: { code: string; s_ref: string[]; evidence: string }[];
  summary: { worst_item_class: DiffClass; max_abs_tl: number; items_diff: number; columns_not_exact: number };
};

const RANK: Record<DiffClass, number> = { exact: 0, null_zero: 0, fp: 1, unstamped: 1, kurus: 2, missing: 3, changed: 3, diff: 4 };
const REAL = new Set<DiffClass>(["kurus", "diff", "changed", "missing"]);

export function computeDiff(p: {
  stored: Row;
  payload: Row;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  breakdown: any;
  result: { yekdemMahsup: number; totalWithMahsup: number; embeddedYekdemAdder: number };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  inputs: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  replayBreakdown: any | null;
  replayTotalWithMahsup: Num;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  overrides: any | null;
  invoiceType: string;
}): CaseDiff {
  const { stored, payload } = p;

  const columns = Object.keys(payload)
    .sort()
    .map((col) => {
      const { cls, delta } = classify(stored[col], payload[col]);
      return { col, stored: stored[col] ?? null, recomputed: payload[col] ?? null, delta, class: cls };
    });

  const rec = {
    ...itemsFromBreakdown(p.breakdown),
    "enerji.gomulu_yekdem": toNum(p.result.embeddedYekdemAdder),
    "yekdem_mahsup.tutar": toNum(p.result.yekdemMahsup),
    "diger_degerler.tutar": toNum(p.inputs?.digerDegerler),
    "odenecek.tutar": toNum(p.result.totalWithMahsup),
  } as Record<string, Num>;
  const rep = {
    ...itemsFromBreakdown(p.replayBreakdown),
    "enerji.gomulu_yekdem": toNum(stored.embedded_yekdem_adder),
    "yekdem_mahsup.tutar": toNum(stored.yekdem_mahsup),
    "diger_degerler.tutar": toNum(stored.diger_degerler),
    "odenecek.tutar": p.replayTotalWithMahsup,
  } as Record<string, Num>;

  const keys = [...new Set([...Object.keys(rec), ...Object.keys(ITEM_COLUMN)])];
  const items = keys
    .map((key) => {
      const colFn = ITEM_COLUMN[key];
      const colVal = colFn ? colFn(stored) : null;
      const storedVal = colFn && colVal != null ? colVal : rep[key] ?? null;
      const source: "column" | "replay" | "none" =
        colFn && colVal != null ? "column" : rep[key] != null ? "replay" : "none";
      const recomputed = rec[key] ?? null;
      const { cls, delta } = classify(storedVal, recomputed);
      return { key, stored: storedVal, stored_source: source, replay: rep[key] ?? null, recomputed, delta, class: cls };
    })
    // İki tarafta da hiç olmayan kalem (ör. m1'de osb.*) listeye girmez.
    .filter((it) => !(it.stored == null && it.recomputed == null));

  const inputCmp = INPUT_COLUMNS.filter((c) => c in payload).map((col) => {
    const { cls, delta } = classify(stored[col], payload[col]);
    return { col, stored: stored[col] ?? null, recomputed: payload[col] ?? null, delta, class: cls };
  });
  const inputs_changed = inputCmp.filter((x) => REAL.has(x.class));
  const unstamped_inputs = inputCmp
    .filter((x) => x.class === "unstamped" || x.class === "null_zero")
    .map((x) => ({ col: x.col, recomputed: x.recomputed, class: x.class }));

  // Neden kuralları yalnız GERÇEK değer farkına bakar (saklıda null = damgasız, fark değil).
  const changed = new Set(inputs_changed.map((x) => x.col));
  const causes: CaseDiff["likely_cause"] = [];
  const add = (code: string, s_ref: string[], evidence: string) => causes.push({ code, s_ref, evidence });
  const sm = stored.invoice_method;
  const pm = payload.invoice_method;

  if (sm == null) add("LEGACY", [], "saklı satırda invoice_method NULL — eski kod/backfill (20260602_002, 20260617_003) yazmış");
  if ((sm != null && pm != null && Number(sm) !== Number(pm)) || changed.has("invoice_from"))
    add("METHOD_CHANGED", [], `saklı metot ${sm ?? "NULL"} (${stored.invoice_from ?? "—"}), bugün çözülen ${pm} (${payload.invoice_from ?? "—"})`);
  if (changed.has("total_consumption_kwh"))
    add("HOURLY_CHANGED", [], `Σcn saklı ${stored.total_consumption_kwh} → bugün ${payload.total_consumption_kwh}`);
  if (
    !changed.has("total_consumption_kwh") &&
    (changed.has("net_positive_draw_kwh") || changed.has("net_excess_feed_kwh") || changed.has("total_production_kwh"))
  )
    add("ALLOCATION_CHANGED", ["S-35"], "net/üretim kWh değişmiş, tüketim aynı (tahsis yapısı ya da gn verisi)");
  const tariffCols = ["unit_price_distribution", "power_price", "power_excess_price", "perakende_enerji_bedeli", "vat_rate", "ges_satis_dagitim_bedeli"];
  const tc = tariffCols.filter((c) => changed.has(c) && !(c === "unit_price_distribution" && p.overrides?.dagitim));
  if (tc.length) add("TARIFF_CURRENT_ONLY", ["S-20"], `tarife kolonları değişmiş: ${tc.join(", ")} (tarife tablosu dönemsiz)`);
  if (changed.has("btv_rate")) add("TARIFF_CURRENT_ONLY", ["S-20", "S-11"], `btv_rate saklı ${stored.btv_rate} → bugün ${payload.btv_rate}`);
  const m = Number(pm);
  if (
    (m === 1 || m === 4 || m === 6) &&
    changed.has("unit_price_energy") &&
    !changed.has("kbk") &&
    !changed.has("unit_price_adjustment") &&
    p.overrides?.enerji?.unitPriceOverride == null
  ) {
    // U = (PTF + Y)·KBK + adj (BII:578). KBK/adj aynıyken U farkı = (PTF + Y) farkı × KBK.
    const kbk = Number(p.inputs?.kbk);
    const adj = Number(p.inputs?.unitPriceAdjustment ?? 0);
    const sumThen = (Number(stored.unit_price_energy) - adj) / kbk;
    const sumNow = Number(p.inputs?.monthlyPTF) + Number(p.inputs?.monthlyYekdem);
    const ptfIfYSame = sumThen - Number(p.inputs?.monthlyYekdem);
    const s = Math.abs(ptfIfYSame) < 1e-6 ? ["S-21", "S-04"] : ["S-21", "S-03"];
    add(
      "ENERGY_UNIT_CHANGED",
      s,
      `yazım anındaki (PTF+YEKDEM) ${sumThen}, bugün ${sumNow} (fark ${sumNow - sumThen} TL/kWh; KBK ${kbk}, adj ${adj} aynı). ` +
        `RPC monthly_ptf_prev_sub ile istemci PTF formülü eşdeğer (367513/2026-09'da SQL ile doğrulandı) → fark, yazımdan sonra ` +
        `PTF ya da YEKDEM verisinin değişmesinden (subscription_yekdem sürümsüz) ya da yazım anındaki eksik veriden. ` +
        `YEKDEM aynı kabul edilirse yazım anı PTF'si ${ptfIfYSame}, bugünkü ${p.inputs?.monthlyPTF}.`
    );
  }
  const st = ["kbk", "unit_price_adjustment", "contract_power_kw", "trafo_degeri", "trafo_kaybi_saatlik", "on_yil", "lisansli_satis", "tariff_type"].filter(
    (c) => changed.has(c)
  );
  if (st.length) add("SETTINGS_CHANGED", ["S-48"], `ayar kolonları değişmiş: ${st.join(", ")}`);
  if (changed.has("month_final_demand_kw") || changed.has("has_demand_data")) add("DEMAND_CHANGED", [], "demand_monthly değişmiş");
  if (changed.has("reactive_ri_percent") || changed.has("reactive_rc_percent")) add("REACTIVE_CHANGED", [], "reaktif yüzdeleri değişmiş (ri/rc ya da Σcn)");
  const yk = ["yekdem_tahmini", "prev_yekdem_tahmini", "prev_yekdem_gerceklesen", "prev_sum_pos", "diger_degerler", "usd_kur", "yekdem_gddk", "yekdem_is_final"].filter((c) => changed.has(c));
  const ymh = classify(stored.yekdem_mahsup ?? null, p.result.yekdemMahsup);
  if (yk.length || RANK[ymh.cls] >= RANK.kurus)
    add("YEKDEM_LATER", ["S-25", "S-05"], `YEKDEM/önceki ay kolonları değişmiş: ${[...yk, ...(RANK[ymh.cls] >= RANK.kurus ? ["yekdem_mahsup"] : [])].join(", ")}`);
  if (p.invoiceType === "backdated" && (changed.has("monthly_yekdem") || changed.has("prev_yekdem_tahmini") || changed.has("prev_yekdem_gerceklesen")))
    add("BACKDATED_DB_WINS", [], "backdated: DB'ye sonradan girilen değer manuel girdiyi eziyor (BII:419, 637-644)");
  if (p.overrides && Object.keys(p.overrides).length > 0)
    add("OVERRIDE_PRESENT", ["S-24"], `dönemde override var: ${Object.keys(p.overrides).sort().join(", ")} — saklı satır eski override'la yazılmış olabilir`);

  const moneyItems = items.filter((i) => !i.key.endsWith(".kwh"));

  // Saklı çıktı kolonu, saklı girdilerin BUGÜNKÜ kodla replay'iyle uyuşmuyor → satır yazıldıktan
  // sonra V3 hesap kodu değişmiş (ya da satır başka bir yolla/override'la yazılmış).
  const stale = moneyItems.filter(
    (i) => i.stored_source === "column" && i.replay != null && i.stored != null && Math.abs(i.replay - i.stored) > KURUS
  );
  if (stale.length)
    add(
      "CODE_CHANGED_SINCE_WRITE",
      [],
      `saklı çıktı ≠ saklı girdilerin bugünkü kodla replay'i (${stale.length} kalem: ${stale.map((i) => `${i.key} Δ${(i.replay as number) - (i.stored as number)}`).join(", ")})`
    );

  // Girdiler ve kolonlu kalemler aynı, yalnız replay'den okunan kalem farklı → replay yolu canlı yoldan ayrışıyor.
  const replayOnly = moneyItems.filter((i) => i.stored_source === "replay" && i.class === "diff");
  const colDiff = moneyItems.some((i) => i.stored_source === "column" && i.class === "diff");
  if (replayOnly.length && !colDiff && inputs_changed.length === 0) {
    const kayseriGate =
      replayOnly.some((i) => i.key === "veris_mahsup.tutar") &&
      p.inputs?.provider === "vhs_kayseri" &&
      stored.invoice_from !== "kayseri_osb" &&
      Number(stored.period_year) * 12 + Number(stored.period_month) >= 2026 * 12 + 7;
    add(
      "REPLAY_PATH_DIVERGENCE",
      kayseriGate ? ["S-06"] : [],
      (kayseriGate
        ? "Kayseri tavan kapısı: replay invoice_from (" + String(stored.invoice_from) + ") ile tavanı AÇIYOR, canlı yol provider=vhs_kayseri ile KAPATIYOR (IS:243-245 ↔ BII:841-843). "
        : "girdiler ve kolonlu kalemler aynı; yalnız replay'den okunan kalem farklı. ") +
        replayOnly.map((i) => `${i.key}: replay ${i.replay} ↔ canlı ${i.recomputed}`).join("; ")
    );
  }

  const worst = moneyItems.reduce<DiffClass>((w, i) => (RANK[i.class] > RANK[w] ? i.class : w), "exact");
  const maxAbs = moneyItems.reduce((mx, i) => (i.delta != null ? Math.max(mx, Math.abs(i.delta)) : mx), 0);
  if (RANK[worst] >= RANK.kurus && causes.filter((c) => c.code !== "OVERRIDE_PRESENT").length === 0)
    add("UNEXPLAINED", [], "girdi kolonlarında gerçek fark yok — elle incelenecek");

  return {
    columns,
    items,
    inputs_changed,
    unstamped_inputs,
    likely_cause: causes,
    summary: {
      worst_item_class: worst,
      max_abs_tl: maxAbs,
      items_diff: moneyItems.filter((i) => i.class === "diff").length,
      columns_not_exact: columns.filter((c) => c.class !== "exact").length,
    },
  };
}
