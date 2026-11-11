# PortEco V3 girdisi — Kalem × Metot matrisi (bugünkü sistem, kanıtlı harita)

> Repo adları: yeni monorepo **PORTECO-V3**. Bu rapordaki kod kanıtları eski dashboard reposu **PORTECO-v3-main-main**'den alındı; o repo yalnız okuma kaynağıdır, ona dokunulmaz ve oradan kod taşınmaz.
> Salt okunur keşif, 2026-10-22. Kod: `main` @ `6c47248` + çalışma ağacı. DB: Supabase `umckzgfxucdbukbiidbd` (yalnız SELECT / `pg_get_functiondef`).
> Hiçbir şey düzeltilmedi, yeniden adlandırılmadı, önerilmedi (Ek A yalnız gözlem). Tesisler serno ile anılır.
> Kanıt biçimi: kodda `dosya:satır` (kök = repo kökü), veride "Q#" = sondaki SELECT listesindeki sorgu. Gösterilemeyen yerde **doğrulanmadı**.
> Kısaltmalar: `CI` = `src/components/utils/calculateInvoice.ts`, `NM` = `src/components/utils/calculateInvoiceNetMethods.ts`, `OSB` = `src/components/utils/calculateInvoiceOsb.ts`, `IM` = `src/lib/invoiceMethods.ts`, `IS` = `src/components/utils/invoiceSnapshots.ts`, `BII` = `src/components/utils/billedInvoiceInputs.ts`, `TD` = `src/components/utils/calculateInvoiceToDate.ts`, `ID` = `src/components/dashboard/InvoiceDetail.tsx`, `DB` = `src/pages/Dashboard.tsx`, `HNA` = `src/components/utils/hourlyNetAggregates.ts`, `GA` = `src/components/utils/gesAllocation.ts`, `GO` = `src/components/utils/calculateGesOlmasaydi.ts`, `OV` = `src/components/utils/invoiceOverrides.ts`, `MR` = `src/components/dashboard/reports/muhasebeReport.ts`.

## Özet (10 satır)

1. **Metot:** kodda ve DB'de 8 metot (`IM:40`, Q1). 7'si kullanımda; **Metot 8'e bugün 0 tesis ve 0 snapshot düşüyor**, çünkü `kayseri_osb.method_id = 1` (Q3, Q4, Q15). 93 abonelik satırının 76'sı Metot 1'de.
2. **Kalem:** 38 kalem anahtarı kataloglandı (§2): 21'i fatura toplamını oluşturuyor, 7'si toplam dışında, 3'ü ayrı belge, 7'si ara/gösterim değeri. Matris 34 satır × 8 metot (§3), kartlarda 78 formül kodu (§3.1).
3. **SAPMA:** aynı kalemi farklı yolda farklı formül, kaynak ya da yuvarlamayla hesaplayan **49 yer** var (§8.3).
4. **Risk 1 — ay içi tahminde PTF = 0.** Ay içi tahmin (`TD`) önce `ptf_tl_kwh` kolonunu okuyor. Bu kolon 2026-05'ten beri tamamen NULL (Q20). `Number(null) = 0` sonlu olduğu için harita 0'larla doluyor ve `monthlyPTF = 0` çıkıyor (`TD:50-53, 201-217, 487`). Etkilenen: Metot 1/4/6 ay içi enerji birim fiyatı.
5. **Risk 2 — Kayseri dağıtım bedeli.** Dashboard'un snapshot'sız canlı yolu ve ay içi tahmin, `vhs_kayseri` tesislerinde dağıtımı sıfırlamıyor (`DB:1061-1062`, `TD:587`). Kesilmiş fatura yolu sıfırlıyor (`BII:533, 724`; `ID:798-802, 954`). Etkilenen: 9 Kayseri aboneliği, hepsi Metot 1.
6. **Risk 3 — fatura sayfası her açılışta koşulsuz `billed` snapshot yazıyor** (`ID:1131`).
   - PTF ya da YEKDEM bulunamazsa 0 ile yazıyor (`ID:576-579, 597-615`).
   - Admin'in farklı PTF kaynağıyla yazdığı satırı eziyor.
   - Aynı dönemde `billed` + `backdated` çift kaydı DB'de mevcut: serno 101234100, 2026-09 (Q23).
7. **Risk 4 — `distribution_tariff_official` tarihsiz** (dönem kolonu yok, Q8, Q13). Geriye dönük fatura ve admin yeniden yazımı bugünkü tarifeyle hesaplıyor. Replay ise donmuş birimleri kullanıyor.
8. **Risk 5 — snapshot replay iki noktada yanlış değer gösteriyor.**
   - Kayseri tavan kapısı replay'de `invoice_from`, canlıda `provider` ile çözülüyor. Serno 80353388'de bu yüzden 2026-07 ve 2026-09 snapshot'larının replay'i tavanlı, canlısı tavansız (Q22, `IS:243-245` / `ID:723-724`).
   - Snapshot'a override'lı değerler yazıldığı için override silinse de replay eski değeri göstermeye devam ediyor (`IS:266`, `NM:605-608`).
9. **Ek tespitler:**
   - `subscription_settings.btv_enabled` ölü kolon; 5 tesiste `owner_subscriptions.btv_enabled` ile çelişiyor (Q9; 6'ncı fark satırı `subscription_settings` satırı olmayan 825191).
   - `unit_price_adjustment` Metot 2/3/5'te yok sayılıyor (`NM:478`).
   - Reaktif uyarı RPC'si UTC ay sınırıyla çalışıyor (Q17, Q19).
10. **Testler:** 5 saf test betiği koşuldu, 896 assert'in tamamı geçti; `check:invoice-methods` 33 bölüm, 419 assert (§11). Boşluklar: KDV yalnız m5/m7/m8'de assert ediliyor, `calculateGesOlmasaydi` hiç test edilmiyor, m1/m2/m3 mutlak toplamı yok.

---

## 1. Metot kataloğu

### 1.1 Metotlar

| id | DB adı (`invoice_methods.name`) | Şirket anahtarları (`invoice_companies.key` → method_id) | Bugün efektif tesis (görünür+aktif) | Snapshot (tüm dönem) | Türediği | Tam fark | Dağıtıcı dalı |
|---|---|---|---|---|---|---|---|
| 1 | Metod 1 | sepas, kcetas, meram, oedas, kayseri_osb | 76 (64) | 115 + 149 metot=NULL eski satır | — (çekirdek) | Aylık netleşme; saatlik net kapısı (`CI:262-266`); Veriş Mahsup satırı ara toplamdan düşülür (`CI:548-555`); YEKDEM mahsubu toplam sonrası eklenir | `IM:382` (`calculateInvoice`) |
| 2 | Metod 2 | uedas | 4 (3) | 8 | — (saatlik-net iskeleti) | Enerji ve YEK sumPos (net); dağıtım sumCn (brüt) (`NM:551`); BTV = enerji + trafo (`NM:667`); YEK Farkı kalemi KDV matrahında (`NM:764`) | `IM:341-342` |
| 3 | Metod 3 | tredas | 4 (4) | 13 | m2 iskeleti | Dağıtım sumPos + Muhtelif-2 (`NM:549-550, 615-618`); BTV = enerji + doğal YEK − kredi + trafo (`NM:662`); 2026-09'dan itibaren bölünmüş dağıtım (`NM:541-548`) | `IM:343-344` |
| 4 | Metod 4 | bka_enerji | 1 (1) | 3 | m1 | Üretim sıfırlanır: `totalProductionKwh = 0`, net alanlar `undefined` (`IM:355-358`) | `IM:348-359` |
| 5 | Metod 5 | ipragaz | 2 (1) | 3 | m2'nin kopyası | BTV = enerji + efektif YEK + trafo (`NM:663-664`); 2026-08'den itibaren YEK enerjiye katlanır (`NM:738-744`) | `IM:345` |
| 6 | Metod 6 | kepsas | 2 (2) | 6 | m4 | m4 tabanı + önceki dönem YEKDEM mahsubunun çıplak tutarı enerjiye gömülür (`IM:361-380`, `NM:353-390`) | `IM:361-380` |
| 7 | Metod 7 \| Meram (MEPAŞ) | (şirket yok; **yalnız override**) | 4 (4) | 2 (yalnız 2026-09) | m2 iskeleti | U = round6((wPos+Y)·KBK+adj) (`NM:473-477`); ayrı YEK yok; Satır 2 = F + GDDK (`NM:624-638`); dağıtım kendi verişiyle (`NM:564-590`); trafo kalemi yok (`NM:492`); YEK Farkı 0 (`NM:526-527`) | `IM:330-340` |
| 8 | Metod 8 \| Kayseri OSB | (yok; `kayseri_osb` şirketi = 1) | **0** | **0** | — (bağımsız) | OSB aylık fiyatı P; reaktif motor içinde; iletim / OSB dağıtım / çekiş / veriş dağıtım; ETV = btv × C × P (`OSB:59-242`) | `IM:303-314` |

Kanıt: Q1 (`invoice_methods`), Q2 (`invoice_companies`), Q4 (efektif dağılım), Q15 (snapshot metot × dönem).

**DB açıklamaları** (`invoice_methods.description`, Q1, kısaltılmış):
- m1 "Mevcut PortEco hesaplama motoru (standart). Sepaş bu metodu kullanır."
- m2 ve m3 "…detaylar kod tarafında tanımlanacak." Açıklama eski; kod artık tam (yalnız tespit).
- m4 "GES'siz düz fatura…"
- m5 "İpragaz: Metod 2 birebir kopyası; tek fark BTV matrahı…"
- m6 "Kepsaş: … çıplak tutar olarak enerji birim fiyatına gömülür…"
- m7 ve m8 kodla tutarlı, ayrıntılı tanım.
- `invoice_methods.is_active` hesapta okunmuyor; tablo yalnız admin sayfalarında kullanılıyor (`src/pages/admin/AdminUsersPage.tsx:255`, `InvoiceMethodsAdmin.tsx:92`).

**Efektif dağılım ayrıntısı (Q4):**

| Metot | Satırlar |
|---|---|
| m1 | sepas 63, kayseri_osb 8, oedas 3, meram 1 (10124578), `invoice_from` yok 1 (80353388) |
| m7 | meram şirketi + `invoice_method_override = 7`: 9034081, 9062757, 10126953, 10128583 |

`owner_subscriptions` 93 satır. Aynı serno iki kullanıcıda olabiliyor (101234100 ve 109900908 ikişer satır, Q6). 825191'in `subscription_settings` satırı yok (Q5 "os without ss" = 1).

### 1.2 Metot çözümü (öncelik sırası)

Tek çözücü `methodForSubscription` (`IM:259-275`):

1. `subscription_settings.invoice_method_override` geçerli 1..8 ise o metot kullanılır (`IM:239-247, 268-272`). Override'da da `invoiceFrom` şirket anahtarı olarak kalır (`IM:254-257`).
2. Override yoksa zincir izlenir: `owner_subscriptions.provider` → aynı kullanıcının `user_integrations.provider` eşleşmesi (ilk kayıt; `created_at` sırası yalnız admin yolunda, `IM:147`) → `invoice_from` → `invoice_companies.method_id` (`IM:218-234`). `method_id` NULL ise 1 (`IM:104-110`).
3. Eşleşme yoksa uyarı verilir ve Metot 1 seçilir (`source: "default"`).

Çözücünün davranışı:
- **Kaynak:** `self` bağlamında RPC `get_my_billing_integrations`; bu RPC `invoice_companies` ile INNER JOIN yapar ve `auth.uid()` kullanır (Q18). `admin` bağlamında doğrudan sorgu (`IM:138-180`).
- `active` filtresi iki yolda da yok.
- 5 dakikalık önbellek (`IM:183`).
- Hata durumunda boş harita döner, yani her tesis Metot 1'e düşer. Override yine çalışır (`IM:211-214`).

Çağıranların çözücüyü nasıl kullandığı §8.1'de.

---

## 2. Kalem kataloğu

"Ara" = `subtotalBeforeVat`'a girer. "KDV" = KDV matrahı (bütün motorlarda KDV matrahı = ara toplam: `CI:557`, `NM:773`, `OSB:164`). "Öd." = ödenecek (`totalWithMahsup`).

| # | Önerilen anahtar | Kod adı | Arayüz adı | Birim | Ara | KDV | Öd. | Metot |
|---|---|---|---|---|---|---|---|---|
| 1 | `enerji.tutar` | `energyCharge` | Enerji Bedeli / Aktif Enerji (m8) | TL | + | + | + | tümü |
| 2 | `enerji.birim` | `unitPriceEnergy` (m1, girdi) / `energyUnitPriceApplied` (net, m8) / `energyUnitPriceShown` (m5 birleşik, m6) | birim fiyat | TL/kWh | — | — | — | tümü |
| 3 | `enerji.matrah_kwh` | m1 `totalConsumptionKwh`; net `sumPos`; m8 `N` | tüketim | kWh | — | — | — | tümü |
| 4 | `enerji.net_tutar` | `netEnergyCharge` | (m1 BTV matrahı) | TL | — | — | — | m1, m4, m6 |
| 5 | `enerji.gomulu_yekdem` | `embeddedYekdemAdderTL` | (enerji satırına gömülü) | TL | enerji içinde | + | + | m6 |
| 6 | `enerji.gomulu_yek` | `yekGomuluTutar` | (enerji satırına gömülü) | TL | enerji içinde | + | + | m5, 2026-08 ve sonrası |
| 7 | `trafo.tutar` | `trafoCharge` | Trafo Kaybı Bedeli | TL | + | + | + | m1–m6 |
| 8 | `trafo.kwh` | `trafoDegeri` girdisi / `meram.trafoKaybiKwh` | trafo kaybı | kWh | — | — | — | m1–m7 |
| 9 | `dagitim.tutar` | `distributionCharge` | Dağıtım Bedeli (m8'de iletim + OSB kalemlerinin toplamı) | TL | + | + | + | tümü |
| 10 | `dagitim.matrah_kwh` | `distributionChargeKwh` / `distributionBaseKwh` | dağıtım kWh | kWh | — | — | — | tümü |
| 11 | `dagitim.birim` | `effectiveDistributionUnitPrice` | birim | TL/kWh | — | — | — | tümü |
| 12 | `dagitim.indirim` | `distributionAdjustment` | Dağıtım mahsubu (muhasebe) | TL | — (bilgi) | — | — | m1, m4, m6, m7 |
| 13 | `yek.tutar` | `yekTahminiCharge` | m2/m5 "YEK Bedeli", m3 "Tahmini YEKDEM" | TL | + | + | + | m2, m3, m5 |
| 14 | `yek_farki.tutar` | `yekFarkiCharge` / m8 `osb.yekdemFiyatFarki` | m2/m5 "YEK Farkı", m3 "Önceki YEKDEM Mahsup", m8 "YEKDEM Fiyat Farkı" | TL | + | + | + | m2, m3, m5, m8 |
| 15 | `muhtelif2.dagitim` | `muhtelif2Dagitim` | Muhtelif-2 (dağıtım bileşeni) | TL | + | + | + | m3 |
| 16 | `muhtelif2.mahsup_kredisi` | `muhtelif2MahsupKredisi` | Muhtelif-2 (mahsuplaşma kredisi) | TL (pozitif tutulur, düşülür) | − | − | − | m3 |
| 17 | `mahsuplasma.birim` | `mahsuplasmaUnitPriceApplied` / `meram.mahsuplasmaBirimFiyat` | mahsuplaşma birim fiyatı | TL/kWh | — | — | — | m3, m7 |
| 18 | `meram.satir2` | `meram.satir2` = `mahsuplasmaFarki` (F) + `gddk` | "YEKDEM Mahsup + GDDK + Mahsuplaşma Farkı" | TL | + | + | + | m7 |
| 19 | `veris_mahsup.tutar` | `verisMahsupBedeli` | Veriş Mahsup | TL | **−** (yalnız m1/m4/m6) | − | − | m1 (m4/m6'da 0; net ve m8'de faturadan düşülmez) |
| 20 | `veris_mahsup.birim` | `verisMahsupBirimFiyat` | (tavan birimi) | TL/kWh | — | — | — | m1 |
| 21 | `btv.tutar` | `btvCharge` | BTV / ETV | TL | + | + | + | tümü |
| 22 | `guc.tutar` | `powerBaseCharge` + `powerExcessCharge` | Güç Bedeli / Güç Aşım | TL | + | + | + | m1–m7 (çift terim) |
| 23 | `reaktif.tutar` | `reactivePenaltyCharge` (m8: `osb.enduktif` + `osb.kapasitif`) | Reaktif Ceza / Endüktif / Kapasitif | TL | + | + | + | tümü |
| 24 | `osb.iletim` | `osb.iletim` | İletim (Aktif Tüketim Payı) | TL | + | + | + | m8 |
| 25 | `osb.dagitim` | `osb.osbDagitim` | OSB Dağıtım Sistemi Kullanım | TL | + | + | + | m8 |
| 26 | `osb.cekis` | `osb.cekis` | Lisanssız Üretim Çekiş | TL | + | + | + | m8 |
| 27 | `osb.veris_dagitim` | `osb.verisDagitim` | Lisanssız Üretim Veriş Dağıtım | TL | + | + | + | m8 |
| 28 | `ara_toplam.tutar` | `subtotalBeforeVat` | KDV Matrahı | TL | = | — | + | tümü |
| 29 | `kdv.tutar` | `vatCharge` | KDV | TL | — | — | + | tümü |
| 30 | `toplam.tutar` | `totalInvoice` | Fatura Toplamı (KDV dahil, mahsup hariç) | TL | — | — | + | tümü |
| 31 | `yekdem_mahsup.tutar` | `yekdemMahsup` (`calculateYekdemMahsup`, `CI:609-641`) | Önceki Dönem YEKDEM Mahsubu (KDV dahil, toplam sonrası) | TL | **toplam dışı** | — | + | m1, m4 (m6'da gömülü, net ve m8'de hiç yok) |
| 32 | `diger_degerler.tutar` | `subscription_yekdem.diger_degerler` | Diğer Değerler (KDV dahil) | TL | toplam dışı | — | + | tümü |
| 33 | `odenecek.tutar` | `totalWithMahsup` = toplam + yekdem_mahsup + diğer (`ID:1083`, `IS:265-268`) | Ödenecek | TL | — | — | = | tümü |
| 34 | `ges_satis.*` | `verisFazlaKwh` / `verisFazlaBedeli` → `calculateGesUretimSatisi` (`src/lib/ges/gesUretimSatisi.ts:109-154`) | GES Üretim Satışı (brüt / dağıtım kesintisi / net) | TL | **toplam dışı** (`CI:544-547`) | — | — | tümü (m8 kesinti 0) |
| 35 | `veris_satis.toplam` | `verisSatisBedeli` | (audit) | TL | girmez (`CI:157`) | — | — | tümü |
| 36 | `medas_veris.*` | `dagitimKendiVeris.medasKwh/medasBirim/medasBedeli` | **Ayrı belge:** MEDAŞ Veriş Faturası (Sistem Kullanım Bedeli) | TL, KDV hariç | **ayrı** (`CI:298-299`) | — | — | m1 (bayraklı), m7 (bayraklı) |
| 37 | `tredas_ges_dagitim.*` | `tredasGesDagitim {kwh, birim, tutar, ownGnKwh}` | **Ayrı belge:** Trepaş GES üretim dağıtım faturası (2026-09 ve sonrası) | TL, KDV hariç | **ayrı** (`NM:290-292`) | — | — | m3 |
| 38 | `kayseri_ek_bedeller.*` | KayseriEkBedellerCard | **Ayrı kart:** Kayseri Ek Bedeller (bilgi) | TL | ayrı | — | — | m1 Kayseri |

Sayım (özet satırı 2), toplam 38 satır:
- Fatura toplamını oluşturan 21: #1, 5–7, 9, 13–16, 18, 19, 21–30.
- Toplam dışı 7: #12, 20, 31–35.
- Ayrı belge 3: #36–38.
- Ara/gösterim değeri 7: #2–4, 8, 10, 11, 17. Bunlar matriste ayrı satır olarak geçer.

**Tredaş Eylül 2026 kuralı:** ayrı belge, giriş `tredasDagitimBolunmus`. Kapı çağıranda kuruluyor (`methodId === 3 && isTredasDagitimBolunmusPeriod`): `BII:849-851`, `ID:755-756`, `TD:770-771`, `DB:1149-1150`, `GO:486-487`, `IS:252-254`.

---

## 3. Matris

Hücre: formül kodu (kart §3.1). `= M1`: Metot 1 ile aynı formül. `—`: kalem yok. `0`: kalem var, değer her zaman 0. "/" ile ayrılmış kodlar dalları gösterir (kart koşuluna bakın).

| Kalem anahtarı | m1 | m2 | m3 | m4 | m5 | m6 | m7 | m8 |
|---|---|---|---|---|---|---|---|---|
| `enerji.birim` | EB-1 | EB-2 | EB-2 | = M1 | EB-2 | = M1 | EB-7 | EB-8 |
| `enerji.matrah_kwh` | EK-1 | EK-N | EK-N | = M1 | EK-N | = M1 | EK-7 | EK-8 |
| `enerji.tutar` | ENR-1 | ENR-N | ENR-N | = M1 | ENR-N / ENR-5B | ENR-6 | ENR-N | ENR-8 |
| `enerji.net_tutar` | NET-1 | (= EK-N × EB, BTV'de kullanılmaz) | ← | = M1 | ← | = M1 | ← | N×P |
| `enerji.gomulu_yekdem` | — | — | — | — | — | GYD-6 | — | — |
| `enerji.gomulu_yek` | — | — | — | — | GYK-5 (2026-08 ve sonrası) | — | — | — |
| `trafo.kwh` | TK-1 | TK-2 | TK-2 | TK-2 | TK-2 | TK-2 | TK-7 | — |
| `trafo.tutar` | TRF-1 | TRF-N | TRF-N | = M1 | TRF-N | = M1 | 0 | 0 |
| `dagitim.tutar` | DAG-1 / DAG-2 / DAG-3 / DAG-4 | DAG-6 | DAG-7 / DAG-8 | DAG-9 | DAG-6 | DAG-9 | DAG-5 | DAG-10 |
| `dagitim.indirim` | DGI-1 | 0 | 0 | 0 (DGI-1 üretimsiz) | 0 | 0 | DGI-7 | 0 |
| `yek.tutar` | — | YEK-1 | YEK-1 | — | YEK-1 / 0 (2026-08 ve sonrası, enerjide) | — | 0 | — |
| `yek_farki.tutar` | — | YKF-1 | YKF-1 | — | YKF-1 | — | 0 | YKF-8 |
| `muhtelif2.dagitim` | — | — | M2D-3 / 0 (2026-09 ve sonrası) | — | — | — | — | — |
| `muhtelif2.mahsup_kredisi` | — | — | M2K-3 | — | — | — | — | — |
| `mahsuplasma.birim` | — | — | MB-3 | — | — | — | MB-3 (işaret ters) | — |
| `meram.satir2` | — | — | — | — | — | — | S2-7 | — |
| `veris_mahsup.tutar` (ara toplamdan düşülen) | VMH-1 | — (kartta VMK-N) | — (kartta) | 0 | — (kartta) | 0 | — (kartta) | 0 |
| `btv.tutar` | BTV-1 | BTV-2 | BTV-3 | = M1 | BTV-5 | BTV-6 | BTV-7 | BTV-8 |
| `guc.tutar` | GUC-1 | = M1 | = M1 | = M1 | = M1 | = M1 | = M1 | 0 |
| `reaktif.tutar` | REA-1 | = M1 | = M1 | = M1 | = M1 | = M1 | = M1 | REA-8 |
| `osb.iletim` / `osb.dagitim` / `osb.cekis` / `osb.veris_dagitim` | — | — | — | — | — | — | — | OSB-1..4 |
| `ara_toplam.tutar` | SUB-1 | SUB-N | SUB-N | = M1 | SUB-N | SUB-6 | SUB-N | SUB-8 |
| `kdv.tutar` | KDV-1 | = M1 | = M1 | = M1 | = M1 | KDV-6 | = M1 | = M1 |
| `toplam.tutar` | TOP-1 | = M1 | = M1 | = M1 | = M1 | = M1 | = M1 | = M1 |
| `yekdem_mahsup.tutar` | YMH-1 | — | — | = M1 (fiilen 0, aşağıya bkz.) | — | gömülü (GYD-6), satır 0 | — | — |
| `diger_degerler.tutar` | DGR-1 | = M1 | = M1 | = M1 | = M1 | = M1 | = M1 | = M1 |
| `odenecek.tutar` | ODE-1 | = M1 | = M1 | = M1 | = M1 | = M1 | = M1 | = M1 |
| `ges_satis.kwh` | GSK-1 | GSK-N | GSK-N | GSK-4 | GSK-N | 0 (bilgi) | GSK-N | GSK-N |
| `ges_satis.brut` | GSB-1 | = M1 | = M1 | = M1 | = M1 | = M1 | = M1 | = M1 |
| `ges_satis.kesinti` | GSD-1 / GSD-M | GSD-1 | GSD-1 / GSD-3 | GSD-1 | GSD-1 | GSD-1 | GSD-1 / GSD-M | GSD-0 |
| `medas_veris.bedeli` (ayrı belge) | MDS-1 (bayrak) | — | — | — | — | — | MDS-1 (bayrak) | — |
| `tredas_ges_dagitim.tutar` (ayrı belge) | — | — | TGD-3 (2026-09 ve sonrası) | — | — | — | — | — |
| `kayseri_ek_bedeller` (kart) | KEB-1 (Kayseri) | — | — | — | — | — | — | — |
| `lisansli_satis` yönlendirmesi | DAG-2 / ENR-1 / BTV-1L | → M1 | → M1 | (yönlendirme yok) | → M1 | (yönlendirme yok) | → M1 | → M1 |

**Matris notları:**
- m4'te `yekdem_mahsup` m1 hesabıyla aynı yoldan geçiyor (`skipsNextMonthYekdemMahsup(4) = false`, `IM:67-69`).
- Lisanslı tesis: m2, m3, m5, m7 ve m8 Metot 1'e yönlendiriliyor (`IM:307, 321-323`). m4 ve m6'nın lisanslı dalı yok: `lisansliSatis` girdisi m1 çekirdeğine aynen geçiyor (`IM:355-372`).

### 3.1 Kalem kartları (formül kodları)

Değişken → kaynak eşlemesi:

| Değişken | Kaynak |
|---|---|
| Σcn | `consumption_hourly.cn` (dönem, `dayjsTR` ay penceresi) |
| Σgn | `consumption_hourly.gn` |
| PTF_cn | m1 aylık PTF; kaynak yola göre değişir (bkz. S-03) |
| Y | `subscription_yekdem.yekdem_value` (m7: `yekdem_final ?? yekdem_value`, `HNA:530`) |
| KBK | `subscription_settings.kbk` (NULL → 1) |
| adj | `subscription_settings.unit_price_adjustment` |
| D | `distribution_tariff_official.dagitim_bedeli` |
| btv | `distribution_tariff_official.btv / 100`; `owner_subscriptions.btv_enabled = false` ise 0 (`BII:550`, `DB:1073-1077`) |
| kdv | `distribution_tariff_official.kdv / 100` |
| perakende | `distribution_tariff_official.perakende_enerji_bedeli` |
| u1 / u2 | `distribution_tariff_official.dagitim_uretici_1/2` |

Saatlik agregalar (`HNA:93-201`): `sumCn`, `sumPos = Σmax(0, cn−effGn)`, `sumMahsup = max(0, sumCn − sumPos)`, `sumExcess`, `sumGn` (tahsis ve p1 fazlası dahil), `wPos`, `wMahsup` (§7).

**Enerji**

| Kod | Formül | Kanıt / not |
|---|---|---|
| EB-1 | U = (PTF_cn + Y)·KBK + adj. Çağıranda kurulur. Birim override'ı (`ov.enerji.unitPriceOverride`) girişte U'nun yerine geçer. | `BII:578`, `ID:793`, `TD:645`, `DB:1058-1059`; override `CI:213-218` |
| EB-2 | wPos·KBK. **adj yok.** Override yerine geçer. | `NM:478-480` |
| EB-7 | roundHalfUp((wPos + Y)·KBK + adj, 6). Override yuvarlanmadan yerine geçer. | `NM:473-480` |
| EB-8 | P = override > `osb_aylik_fiyatlar.enerji_birim_fiyati` (o ay ya da en yakın önceki ay; önceki aydan alınırsa `fiyatTahmini`). İkisi de yoksa `OsbInvoiceInputError`. | `OSB:83-93`; `HNA:628-633, 679-710` |
| EK-1 | Σcn (trafo hariç) | `CI:225` |
| EK-N | sumPos | `NM:488` |
| EK-7 | sumPos, t dahil (satırlara t eklenmiş) | `HNA:251-268`, `src/components/utils/trafoKaybi.ts:149-176` |
| EK-8 | N = sumPos | `OSB:77` |
| ENR-1 | U × Σcn. Tutar/exclude override'ı satırı değiştirir, BTV'ye akmaz. | `CI:225, 498` |
| ENR-N | sumPos × EB (m2/m3/m5/m7) | `NM:488, 700` |
| ENR-5B | ENR-N + `yek.tutar` (efektif). `yekEnerjiyeGomulu = true`, YEK satırı 0. Kapı: `ipragazYekBirlesik` (2026-08 ve sonrası). | `NM:738-744` |
| ENR-6 | ENR-1 (üretimsiz) + adderTL | `NM:379-382` |
| ENR-8 | N × P | `OSB:96, 148` |
| NET-1 | U × netEnergyKwh. netEnergyKwh = lisanslı ise Σcn; saatlik net kapısı açıksa sumPos; değilse \|Σcn − veriş\|. | `CI:367-372` |
| GYD-6 | adderTL = (Y_final − Y_tahmini)_{M−1} × KBK × kWh_{M−1}, çıplak tutar. Δenerji = adder, ΔBTV = adder·btv (koşulsuz), ΔKDV. | `NM:353-390`; çağıran `BII:871-890`, `ID:1054-1068` (`computeYekdemMahsupDetailed`, `OV:653-699`) |
| GYK-5 | `yekGomuluTutar` = efektif YEK | `NM:741` |

**Trafo**

| Kod | Formül | Kanıt / not |
|---|---|---|
| TK-1 | t = `trafo_kaybi_saatlik` > 0 ise round6(t × dönem saat sayısı) (`trafo_degeri` yok sayılır); değilse aylık `trafo_degeri` | `trafoKaybi.ts:108-139`; yalnız `methodId === 1` iken çağrılır (`BII:505-515`, `ID:738-748`, `TD:561-572`, `DB:1014-1024`) |
| TK-2 | Aylık `trafo_degeri` | `CI:228-231`, `NM:492-494` |
| TK-7 | t × saat (yuvarlamasız), sumCn içinde; aylık `trafo_degeri` kullanılmaz | `trafoKaybi.ts:175`, `NM:492` |
| TRF-1 | U × trafo kWh | `CI:233` |
| TRF-N | EB × `trafo_degeri` (m7'de 0) | `NM:492-495`; override `NM:702` (m7 hariç) |

**Dağıtım**

| Kod | Formül | Kanıt / not |
|---|---|---|
| DAG-1 | Mahsuplu m1. C = Σcn + trafo; baz = sumPos (yoksa max(0, Σcn − veriş)). Net üretici (veriş > Σcn): (C·D)/2. Değilse: C·D − veriş·D/2. baz > 0 ise birim = tutar / baz, tutar = birim × baz; baz = 0 ise birim 0, tutar sadeleştirilmiş formülle. Ayrım **aylık** (saatlik kapıdan bağımsız). | `CI:328-359` |
| DAG-2 | Lisanslı: D × Σcn (**trafo hariç**, `CI:246-249`) | `CI:322-327` |
| DAG-3 | Kayseri: 0. `excludeDistributionCharge = provider === 'vhs_kayseri'`; çağıran ayrıca D = 0 yapar. | `CI:289-294`; `BII:486, 533, 724`; `ID:720, 798-802, 954` |
| DAG-4 | Kendi verişiyle (MEDAŞ usulü). C = Σcn + trafo (lisanslı **dahil**), G = tahsis öncesi ham Σgn. birim = roundHalfUp(D·(C − min(G,C)/2)/C, 6); tutar = roundHalfUp(C × birim, 2). | `CI:295-321`; `dagitimKendiVeris.ts:66-79` |
| DAG-5 | m7: DAG-4 yardımcısı, C = sumCn (t dahil), G = `meram.ownGnTotal`. Bayraktan bağımsız her zaman uygulanır. | `NM:564-590` |
| DAG-6 | sumCn × D (brüt). Trafo dağıtım tabanına girmez. | `NM:551-552` |
| DAG-7 | m3, 2026-09 öncesi: sumPos × D (+ M2D-3) | `NM:549-550` |
| DAG-8 | m3, 2026-09 ve sonrası: max(sumCn − ownGn, 0) × D. ownGn = `methodInputs.ownGnTotal ?? sumGn`. | `NM:541-548` |
| DAG-9 | m4/m6: m1 çekirdeği, üretimsiz. Sonuç D × (Σcn + trafo). | `IM:355-357, 369-372` + `CI:331-358` |
| DAG-10 | m8: iletim + OSB dağıtım + çekiş + veriş dağıtım (OSB-1..4). `dagitim` override'ı **uygulanmaz**. | `OSB:161` |
| DGI-1 | round'suz (C·D) − dağıtım | `CI:358` |
| DGI-7 | round2(C·D) − tutar | `dagitimKendiVeris.ts:74`, `NM:574` |

**YEK, YEK Farkı, Muhtelif-2, Satır 2**

| Kod | Formül | Kanıt / not |
|---|---|---|
| YEK-1 | sumPos × Y × KBK. Override önceliği: exclude > tutar > birim > doğal. Satır ve KDV için efektif değer kullanılır. | `NM:506-525, 725` |
| YKF-1 | prevSumPos × (Y_gerçekleşen,M−1 − Y_tahmini,M−1) × KBK, KDV öncesi kalem. Girdi eksikse 0. `yekdem_mahsup` override'ı köprülenir; manuel değer kazanır, `payload.total_kwh` / `payload.diff_yekdem`. | `NM:317-330, 411-444, 526-535`. prevSumPos: herhangi bir metodun önceki ay `billed` snapshot'ındaki `net_positive_draw_kwh` (`HNA:360-371`) |
| YKF-8 | prevN × `osb_aylik_fiyatlar.yekdem_fark_birim_fiyati` (köprü: tahmini 0, KBK 1). prevN yalnız m8 snapshot'ından ve `osb_enerji_birim_fiyati` dolu satırdan alınır. Matraha girer, ETV'ye girmez. | `OSB:111-117`; `HNA:565-577` |
| M2D-3 | sumMahsup × D. Bölünmüş dönemde 0. | `NM:616` |
| M2K-3 | sumMahsup × MB-3 (kredi, matrahtan düşülür) | `NM:617, 746, 766` |
| MB-3 | Öncelik: `mahsuplasma` birim override'ı > snapshot'ta donmuş `mahsuplasma_unit_price` > perakende − (wMahsup + Y)·KBK (taban yok, negatif olabilir) > EB (T-0, eski snapshot yedeği) | `NM:596-611` |
| S2-7 | F + GDDK. F = −(sumMahsup × MB-3). GDDK: `yekdem_gddk` exclude → 0; tutar override; `meram.gddk`; yoksa 0. | `NM:624-638` |

**Veriş mahsup, BTV**

| Kod | Formül | Kanıt / not |
|---|---|---|
| VMH-1 | verisMahsupKwh × U, ara toplamdan **düşülür**. kWh: lisanslı ise 0; saatlik net kapısı açıksa max(0, Σcn − sumPos); değilse min(veriş, Σcn). 2026-07 ve sonrası, Kayseri dışı ve perakende < U ise birim = perakende ve BTV += kWh·(U − perakende)·btv. | `CI:420-426, 443-468, 554` |
| VMK-N | Net ailede sumMahsup × EB; yalnız GES kartı/audit için, faturadan düşülmez. m8'de 0. | `NM:755`, `OSB:196` |
| BTV-1 | (NET-1 + TRF-1) × btv (+ VMH-1 tavan deltası). Enerji/trafo tutar override'ı matraha akmaz. `btv` tutar override'ı en son uygulanır. | `CI:373-375, 460-461, 501` |
| BTV-1L | Lisanslı: NET-1 × btv (trafo hariç) | `CI:373-374` |
| BTV-2 | (ENR-N_doğal + TRF-N) × btv | `NM:660-668` |
| BTV-3 | (ENR-N + YEK_doğal − M2K-3 + TRF-N) × btv. `yek` override'ı m3 BTV'sini değiştirmez. | `NM:661-662` |
| BTV-5 | (ENR-N + YEK_efektif + TRF-N) × btv | `NM:663-664` |
| BTV-6 | BTV-1 (üretimsiz) + adder × btv (btv override'ı olsa bile) | `NM:383` |
| BTV-7 | (ENR-N + S2-7) × btv | `NM:665-666` |
| BTV-8 | btv × C × P (brüt C, efektif P) | `OSB:129` |

**Güç, reaktif, OSB kalemleri**

| Kod | Formül | Kanıt / not |
|---|---|---|
| GUC-1 | Yalnız `tariffType === 'dual'`: power_price × contract_kW + max(0, demand − contract) × excess_price. demand = `demand_monthly.max_demand_kw` × `owner_subscriptions.multiplier`; contract = `guc_bedel_limit`. `guc` override'ı tek kalem: base = toplam, aşım = 0. | `CI:378-390, 504-516`; `NM:671-681, 707-716`; multiplier `BII:567-569` |
| REA-1 | **Çağıranda.** ri% = ri/Σcn·100, rc% = rc/Σcn·100. Ceza enerjisi = (ri% > 20 ? ri : 0) + (rc% > 15 ? rc : 0); TL = ceza enerjisi × `reaktif_bedel`. Motor yalnız `reaktif` tutar/exclude override'ını uygular. Payload override'ı (ri/rc kWh) çağıranda uygulanır. | `ID:851-874`, `BII:66-67, 796-810`, `TD:608-623` (payda `billableKwh`); motor `CI:393-396, 502` |
| REA-8 | Motor içinde. riKwh/rcKwh (payload override'ı mutlak); %'ler C'ye göre; endüktif = ri% > 20 ? ri·r; kapasitif = rc% > **20** ? rc·r; r = `reaktif_bedel`. Çağıranın cezası kullanılmaz. | `OSB:39-43, 98-107, 150-157` |
| OSB-1 | İletim = C × `kayseri_ek_bedeller.iletim_bedeli_aktif_tuketim` | `OSB:121` |
| OSB-2 | OSB dağıtım = G ≤ 0 ise C × `osb_dagitim_kullanim_bedeli`, değilse 0 | `OSB:122` |
| OSB-3 | Çekiş = G > 0 ise C × `lisanssiz_uretim_cekis_bedeli` | `OSB:123` |
| OSB-4 | Veriş dağıtım = G > 0 ise max(0, G − C) × u1 | `OSB:124-125` |

**Toplamlar, mahsup, diğer değerler**

| Kod | Formül | Kanıt / not |
|---|---|---|
| SUB-1 | enerji + trafo + dağıtım + BTV + güç + reaktif − VMH-1 | `CI:548-555` |
| SUB-N | enerji + trafo + YEK + YKF + dağıtım + Muhtelif-2 net + S2-7 + güç + reaktif + BTV | `NM:760-770` |
| SUB-6 | SUB-1 + adder·(1 + btv) | `NM:384` |
| SUB-8 | aktif enerji + reaktif + YKF-8 + OSB-1..4 + ETV | `OSB:162-163` |
| KDV-1 | ara toplam × kdv (yuvarlamasız) | `CI:557`, `NM:773`, `OSB:164` |
| KDV-6 | KDV-1 + Δara × kdv | `NM:385` |
| TOP-1 | ara toplam + KDV | `CI:558` |
| YMH-1 | (Y_new − Y_old) × KBK × kWh_{M−1} × (1 + btv) × (1 + kdv). Toplam sonrası, KDV dahil. Override: `computeYekdemMahsupWithOverride` (`OV:567-641`; payload için old = 0 / new = diff hilesi `OV:537-543`). Hesaplanmayanlar: `skipsNextMonthYekdemMahsup` (net aile + m8) ve lisanslı. | `CI:609-641`; çağıranlar `DB:1160-1230`, `ID:1069-1074`, `BII:891-903`, `TD:789-867` |
| DGR-1 | `subscription_yekdem.diger_degerler` (KDV dahil); ödenecek tutara doğrudan eklenir | `BII:236-247`, `ID:337-359`, `IS:267` |
| ODE-1 | TOP-1 + YMH + DGR | `ID:1083`, `DB:1249, 1707`, `BII:913-914`, `TD:871`, `IS:265-268` |

**GES satışı, MEDAŞ, Trepaş, Kayseri ek bedeller**

| Kod | Formül | Kanıt / not |
|---|---|---|
| GSK-1 | m1 satış kWh: lisanslı ise tüm veriş; saatlik net kapısı açıksa sumExcess (+ havuz fazlası); değilse max(0, veriş − Σcn) | `CI:429-435` |
| GSK-N | sumExcess | `NM:814`, `OSB:194` |
| GSK-4 | m4: dönem toplam üretimi | `src/lib/ges/gesSatisMahsup.ts:129-132` |
| GSB-1 | kWh × (on_yil && usd_kur > 0 ? 0.133 × `subscription_yekdem.usd_kur` : perakende) | `CI:437-441, 470`; `NM:751-756`; `gesUretimSatisi.ts:109-154` |
| GSD-1 | Kesinti = kWh × (lisanslı ? u1 : u2) | `BII:536-541`, `ID:818-823`, `TD:591-596` |
| GSD-0 | m8 lisanssız: 0 (aynı satırlar) | |
| GSD-3 | m3, 2026-09 ve sonrası: D/2 × (`sold_only` ? satış kWh : Σgn) | `gesUretimSatisi.ts:161-180`; `ges_sale_dist_basis` |
| GSD-M | MEDAŞ katkı toplamı = roundHalfUp(Σ satır, 2) | `src/lib/ges/medasVerisKesinti.ts:150-189` |
| MDS-1 | max(0, G − C) × u1, round2, KDV hariç, perakende toplamına girmez | `dagitimKendiVeris.ts:75-76`; `CI:311-321`; `NM:577-589` |
| TGD-3 | Σgn × D/2. Ana toplama girmez; GES kartında kesinti olarak gösterilir. | `NM:834-843` |
| KEB-1 | OSB dağıtım tabanı = max(0, C − veriş); çekiş tabanı = veriş; KDV **0.2 sabit**. m8 motorundan farklı formül, bkz. S-41. | `src/components/dashboard/KayseriEkBedellerCard.tsx:20, 47-57` |

**Gösterim ve yuvarlama notları:**
- Bütün motorlarda ara toplam, KDV ve toplam **yuvarlanmaz**. Yalnız DAG-4/DAG-5/MDS-1 ve EB-7 yuvarlanır (§6).
- Net ailede gösterilen enerji birimi `energyUnitPriceApplied`, m6'da `energyUnitPriceShown = enerji / brüt` (`NM:368, 388`), m5 birleşikte `enerji / sumPos` (`NM:852-853`).

---

## 4. Parametre haritası

Dağılım sorguları: Q5 (`subscription_settings`, 92 satır), Q6 (`owner_subscriptions`, 93 satır), Q7 (tesis bazında), Q10.

| tablo.kolon | Tip | Varsayılan | Tarihli mi? | Etkilediği kalem / metot | Bugünkü dağılım |
|---|---|---|---|---|---|
| `user_integrations.invoice_from` | text | NULL | hayır | metot seçimi (tümü) | sepas 28, kayseri_osb 4 (vhs_kayseri 3 + manual 1), oedas 3, tredas 3, meram 2, uedas / kepsas / bka_enerji / ipragaz 1'er (Q11) |
| `invoice_companies.method_id` | smallint | — | hayır | metot seçimi | §1.1 (Q2) |
| `subscription_settings.invoice_method_override` | smallint | NULL | hayır | metot seçimi (aboneliğin) | 7: 4, NULL: 88 |
| `owner_subscriptions.provider` | text | — | hayır | metot eşlemesi; `vhs_kayseri` → DAG-3, M1 tavanı kapalı | sepas 66, vhs_kayseri 9, meram 5, _manuel-uedas 4, tredas 4, oedas 3, kcetas 2 |
| `owner_subscriptions.btv_enabled` | bool | true | hayır | btv oranı → BTV-*, GYD-6, YMH-1 | true 86 / false 7 |
| `subscription_settings.btv_enabled` | bool | true | — | **ölü**: `src/` okumuyor (grep); `owner_subscriptions`'a taşındı (`supabase/migrations/20260216_002_move_btv_enabled_to_owner_subscriptions.sql`); kolon DB'de duruyor | true 90 / false 2. **5 tesiste `owner_subscriptions` değeriyle çelişiyor**: 51226, 51942, 80184, 566999, 52496 (ss = true, os = false). 6'ncı fark satırı 825191, `subscription_settings` satırı yok (Q7, Q9) |
| `owner_subscriptions.multiplier` | numeric | NULL → 1 | hayır | yalnız demand → GUC-1. cn/gn'ye uygulanmaz (`BII:567-569`) | 1: 10, diğer: 83 |
| `subscription_settings.kbk` | numeric | NULL → 1 (çoğu yol) | hayır | EB-1, EB-2, EB-7, YEK-1, YKF-1, MB-3, YMH-1, GYD-6 | NULL 2, 1: 9, diğer 81 |
| `subscription_settings.terim` | enum | tek_terim | hayır | tarife satırı seçimi; çift terimde GUC-1 | tek 85 / çift 7 |
| `subscription_settings.gerilim`, `tarife` | enum | OG / sanayi | hayır | tarife satırı (D, btv, kdv, perakende, u1, u2, reaktif) | AG 8 / OG 84; sanayi 68, ticarethane 22, tarımsal 2 |
| `subscription_settings.guc_bedel_limit` | numeric | NULL | hayır | GUC-1 sözleşme gücü; alternatif terimde NULL ise demand × 1.1 (`AlternateTariffInvoiceSection.tsx:282-296`) | >0: 33, NULL: 59 |
| `subscription_settings.trafo_degeri` | numeric | NULL | hayır | TK-1, TK-2 | >0: 12 |
| `subscription_settings.trafo_kaybi_saatlik` | numeric | NULL | hayır | TK-1 (m1, t > 0), TK-7 / EK-7 (m7), tahsis kapasitesi (`GA:173-185, 337-351`) | >0: 2 (9062757, 10126953; ikisi de m7) |
| `subscription_settings.on_yil` | bool | false | hayır | GSB-1 (USD) | true: 1 (10124578) |
| `subscription_settings.lisansli_satis` | bool | false | hayır | DAG-2, BTV-1L, VMH = 0, net/m8 → M1 | true: 1 (10124578) |
| `subscription_settings.unit_price_adjustment` | numeric | NULL | hayır | EB-1, EB-7, GO; **m2/m3/m5'te yok** | ≠0: 10 (m1 9, m4 1; Q10) |
| `subscription_settings.dagitim_kendi_veris` | bool | false | hayır | DAG-4 (m1), MDS-1 (m1/m7). Dağıtıcı m1 dışındaki tüm metotlarda alanı siliyor; m7'ye ham girdiyi ayrıca geçiriyor (`IM:297-300, 339`) | true: 4 (10124578 m1; 9062757, 10126953, 10128583 m7) |
| `subscription_settings.ges_sale_dist_basis` | text | 'total_veris' | hayır | GSD-3 (m3, 2026-09 ve sonrası) | sold_only: 1 (52503) |
| `subscription_settings.anlik_uretim_kullanimi` | bool | NULL | hayır | yalnız GES olmasaydı (arazi dalı) | false 4 / NULL 88 |
| `subscription_settings.satis_hakki` | numeric | NULL | hayır | yalnız yıllık satış hakkı kartı | >0: 2 |
| `subscription_settings.muhasebe_excel_enabled` / `_format` | bool / text | false / 'standard' | hayır | muhasebe Excel'i (m1, m2, m5) | 1 tesis (99980910, penguen_tahakkuk) |
| `subscription_settings.alerts_enabled` | bool | true | hayır | reaktif uyarıları | false: 2 |
| `subscription_yekdem.yekdem_value` | numeric | — | **evet** (yıl, ay) | Y: EB-1, YEK-1, MB-3, YKF-1 (önceki ay) | 2026-09: 79 satır; 2026-08: 84 (Q12) |
| `subscription_yekdem.yekdem_final` | numeric | — | evet | YMH-1, YKF-1, GYD-6, EB-7 (m7 Y) | 2026-09: 46/79 dolu; 2026-08: 67/84 |
| `subscription_yekdem.diger_degerler` | numeric | — | evet | DGR-1 | ≠0: aylık 0–6 tesis |
| `subscription_yekdem.usd_kur` | numeric(10,4) | NULL | evet | GSB-1 | ayda en çok 3 satır dolu |
| `distribution_tariff_official.*` | numeric | — | **hayır (dönem kolonu yok)** | D, btv, kdv, güç, reaktif, perakende, u1, u2 | 9 satır (terim × gerilim × tarife); btv 1 (sanayi, tarımsal) / 5 (ticarethane); kdv 20; son kayıt 2025-12-29 (Q13) |
| `demand_monthly.max_demand_kw`, `is_final` | numeric / bool | — | evet | GUC-1 | 967 satır; 2025-12 – 2026-10 (Q14) |
| `epias_ptf_hourly.ptf_tl_mwh` | numeric | — | evet (saat) | PTF_cn, wPos, wMahsup | 2026'da her saat dolu (Q20) |
| `epias_ptf_hourly.ptf_tl_kwh` | numeric | — | evet | yalnız ay içi tahmin (`TD:201-217`) | **2026-05'ten beri 0 dolu** (2026-02: 0, 2026-04: 24/720) (Q20) |
| `consumption_hourly.cn/gn/ri/rc` | numeric | — | evet (saat) | tüm kWh tabanları, REA-* | yazan kod bu repoda yok (aril-sync), kontrol edilmedi |
| `ges_plants.tahsis_modu` / `source_serno` / `linked_serno` / `is_active` | text / bigint | 'sirali' (kodda) | hayır | tahsis → sumGn, sumPos, sumExcess (§7) | sirali 29 santral / 9 atama; saatlik_oransal 2 / 3; toplam_oransal 1 / 3 (Q16) |
| `ges_mahsup_assignments.priority` | int | — | hayır | şelale sırası, havuz fazlasının sahibi | 15 atama (Q16) |
| `invoice_line_overrides.*` | — | — | evet (yıl, ay) | §9 | enerji 4 (birim, 2026-08, m1 Kayseri sernoları); reaktif 3 (2 exclude, 1 payload); yekdem_gddk 4 (tutar); yekdem_mahsup 2 (1 exclude, 1 payload) (Q21) |
| `osb_aylik_fiyatlar.enerji_birim_fiyati` / `yekdem_fark_birim_fiyati` | numeric | yekdem_fark 0 | evet | EB-8, YKF-8 | 1 satır (kayseri_osb, 2026-08) (Q14) |
| `kayseri_ek_bedeller.*` | numeric | — | **hayır** | OSB-1..3, KEB-1 | 7 satır / 6 serno (Q14) |
| `subscription_settings.title`, `nickname`, `is_hidden`, `active` | — | — | — | hesaba girmez (görünürlük) | is_hidden true: 14 |

Kilit: `subscription_settings` kolonlarını admin dışında yalnız `nickname`, `title`, `is_hidden` ve `alerts_enabled` için değiştirmek mümkün (`guard_subscription_settings_columns`, Q18).

---

## 5. Tarih koşulları ve tesise özel dallar

### 5.1 "Şu tarihten itibaren" dalları

Hepsi y×12+m sıralı karşılaştırma; geçersiz girdide false döner.

| Koşul | Değer | Tanım | Etkilediği kalem / metot | Çağıran kapıları |
|---|---|---|---|---|
| `M1_MAHSUP_CAP_EFFECTIVE` / `isM1MahsupCapPeriod` | ≥ 2026-07 | `CI:121-131` | VMH-1 birim tavanı + BTV deltası; m1 (m4/m6'da veriş 0) | `BII:841-843` (Kayseri dışı); `ID:723-724`, `TD:764-765`, `DB:1142-1144, 1631-1634` (`provider !== 'vhs_kayseri'`); replay `IS:243-245` (`invoice_from !== 'kayseri_osb'`) |
| `IPRAGAZ_YEK_BIRLESIK_BASLANGIC` | ≥ 2026-08 | `NM:247-257` | ENR-5B, YEK = 0, GYK-5; m5 | `BII:845-847`, `ID:752-753`, `TD:767-768`, `DB:1146-1147`, `GO:484`, `IS:248-250` |
| `TREDAS_DAGITIM_BOLUNMUS_BASLANGIC` | ≥ 2026-09 | `NM:232-242` | DAG-8, M2D = 0, TGD-3, GSD-3; m3 | `BII:849-851`, `ID:755-756`, `TD:770-771`, `DB:1149-1150`, `GO:486-487`, `IS:252-254`, uyarı `IS:117` |
| `BACKDATED_MIN_PERIOD` | ≥ "2026-05" | `src/components/utils/backdatedInvoice.ts:33, 83-89` | geriye dönük fatura üretilebilir dönemler | — |
| OSB fiyat dönemi | o ay yoksa en yakın önceki ay (`fiyatTahmini`); YEKDEM farkı yalnız tam eşleşmede | `HNA:628-633, 679-710` | EB-8, YKF-8 | — |
| Trafo ızgara kapağı | cari dönemde son veri saatine kadar | `trafoKaybi.ts:61-75` | TK-1, TK-7 | — |
| Ay içi projeksiyon f = ayın gün sayısı / bugünün günü | çalışma anına bağlı | `TD:671-676` | tüm ay içi kalemler | — |
| Fatura sayfası dönemi M−1 sabit | çalışma anına bağlı | `ID:491-496`; RPC `monthly_ptf_prev_sub` da "now − 1 ay" penceresini kullanır (Q18) | — | — |
| Muhasebe REBASE (2026-07-28), Penguen tek sayfa (2026-08-11) | yalnız yorumda tarih; kod dalı değil | `MR:311`, `muhasebeXlsxBuild.ts:93` | — | — |

### 5.2 Tesise, şirkete ya da sağlayıcıya özel dallar

Kodda serno sabitiyle açılan dal **yok**: `src/` içinde sernolar yalnız yorumlarda geçiyor (`BII:82`, `IS:750`, `InvoiceOverridesAdmin.tsx:283`). Özel durumlar **veriyle** açılıyor:

| Durum | Mekanizma | Tesisler (DB) | Etki | Kanıt |
|---|---|---|---|---|
| As Beton → Meram usulü (m7) | `invoice_method_override = 7` | 9034081, 9062757, 10126953, 10128583 | tüm kalemler m7 | Q7; `supabase/data-fixes/2026-10-14_asbeton_m7_override.sql`; kolon yorumu (Q24). Repoda izlenmeyen `supabase/migrations/20261020052404_update_invoice_method_override_comment.sql` aynı yorumu taşıyor |
| Aynı şirketin m1'de kalan tesisi | override yok + lisanslı + on_yil + dagitim_kendi_veris | 10124578 | DAG-4 (lisanslı dahil), GSB-1 USD | Q7 |
| Kayseri OSB (m1 içinde) | `owner_subscriptions.provider === 'vhs_kayseri'` | 9 abonelik | DAG-3, M1 tavanı kapalı, KEB-1 kartı | `BII:486`, `ID:720`, `TD:765`, `DB:1144, 1634`; `InvoiceOverridesAdmin.tsx:544` |
| Kayseri kimlik uyumsuzluğu | provider = vhs_kayseri, ama kullanıcının entegrasyonu `manual` → `invoice_from` NULL | 80353388 | canlı: tavan kapalı; replay: tavan açık (S-06) | Q7, Q22; `IM:226-232` |
| `kayseri_osb` şirket anahtarı | replay tavan kapısı; OSB fiyat anahtarı varsayılanı | — | VMH-1, EB-8 | `IS:245`; `HNA:549, 612`; `backdatedInvoice.ts:304` |
| Metot 7 algılaması | `invoice_method_override === 7` (çözücü kullanılmadan) | 4 | MEDAŞ katkısında aylık trafo yok sayılıyor; t tahsise giriyor | `medasVerisKesinti.ts:227`; `GA:173-185` (PostgREST `.or`) |
| Trepaş `sold_only` | `ges_sale_dist_basis` | 52503 | GSD-3 | `supabase/data-fixes/2026-10-16_52503_ges_sale_dist_basis.sql` |
| Penguen tahakkuk | `muhasebe_excel_format = 'penguen_tahakkuk'` + Metot 2 | 99980910 | yalnız muhasebe çıktısı | `ID:1518`; `src/components/dashboard/reports/penguenTahakkukView.ts:128-147` |
| Kayseri → m8 geçişi | **uygulanmamış**, data-fix bekliyor | — | m8 bugün kullanılmıyor | Q2 (`kayseri_osb = 1`); bellek notu ve data-fix (`20261001_003…`, alt ajan raporu; dosya adı doğrulanmadı) |
| Veri SQL'lerinde sabit kodlu kimlikler | `supabase/data-fixes/2026-10-14_asbeton_m7_override.sql:35-51` (kbk 0.952, GDDK 82.26 / 1180.11 / 51.54); bazı migration'larda kullanıcı id'leri | — | — | alt ajan raporu; kimlikler rapora alınmadı |

---

## 6. Yuvarlama ve sayı tipi

| Yer | Fonksiyon | Hane | Ara / sonuç | Kanıt |
|---|---|---|---|---|
| m1 motoru (enerji, dağıtım DAG-1, BTV, ara toplam, KDV, toplam) | yok | — | ham float | `CI` (round çağrısı yok) |
| Net motorlar m2/m3/m5 | yok | — | ham | `NM` |
| m7 enerji birimi U | `roundHalfUp` (half-up, `toPrecision(15)` epsilon koruması) | 6 | ara | `NM:473-477`; `dagitimKendiVeris.ts:30-36` |
| DAG-4 / DAG-5 birim | `roundHalfUp` | 6 | ara | `dagitimKendiVeris.ts:72` |
| DAG-4 / DAG-5 tutar, indirim, MDS-1 | `roundHalfUp` | 2 | sonuç | `dagitimKendiVeris.ts:73-76` |
| MEDAŞ katkı toplamı | `roundHalfUp` | 2 | sonuç | `medasVerisKesinti.ts:184-187` |
| MEDAŞ kartı KDV ve toplam | round2 | 2 | sonuç | `MedasVerisFaturasiCard.tsx:30-31` (alt ajan) |
| m1 trafo kWh (t × saat) | `Math.round(x·1e6)/1e6` | 6 | ara | `trafoKaybi.ts:130` |
| m7 trafo kWh | yok | — | ham | `trafoKaybi.ts:175` |
| m8 | yok | — | ham | `OSB` |
| Snapshot yazımı | yok; ham float, hassasiyetsiz `numeric` kolonlara | — | — | `IS:497-662`; Q8 (yalnız `usd_kur numeric(10,4)`) |
| Gösterim | `fmtMoney2` 2 hane; birim 6 hane | — | yalnız ekran | `ID:96-115`, `InvoiceSnapshotDetail.tsx:45-48` |
| Raporlar (Excel) | `round2`; toplam satırı yuvarlanmış hücrelerden | 2 / 6 | sonuç | `exportInvoiceComparisonXlsx.ts:42-64` |
| Muhasebe Excel'i | kalem hücreleri r6, formül sonuçları tam hassasiyet | 6 | — | `muhasebeXlsxBuild.ts:43, 326-337` |

**Float kaynaklı kuruş farkı riski olan yerler:**
1. m1 ve net motorlar satır bazında yuvarlamıyor; tedarikçi faturası satır bazında yuvarlıyor. Kuruş farkı burada doğuyor; kabul testleri ±0.01–±5 tolerans kullanıyor (§11).
2. `toPrecision(15)` olmadan aynı formül 0,59122849999… çıkıyor ve 105177,24 yerine 105177,42 hatası verirdi (`dagitimKendiVeris.ts:15-17`). Diğer motorlarda bu koruma yok.
3. `usd_kur` snapshot'ta numeric(10,4). Geriye dönük faturada elle girilen kur 4 haneyi aşarsa replay farklı `verisFazlaBedeli` üretir (alt ajan: `backdatedInvoice.ts:400-408`).
4. Reaktif payload idempotens kısa devresi float eşitliğine dayanıyor (`OV:474`). Replay'de riKwh = %/100 × C dönüşümü var (`IS:149-150`).
5. Backfill SQL numeric aritmetikle, JS double ile hesapladı. 122 satırın 117'si 2 hanede eşleşti (`supabase/migrations/20260602_002…:13-16, 130`; alt ajan).
6. Grafik serisi saklı ham `total_with_mahsup` değerini topluyor (`supabase/migrations/20260602_001…:103`).

---

## 7. Girdi katmanı

### 7.1 Saatlik netleştirme

- **Kaynak:** `consumption_hourly`, `fetchAllConsumption` ile (`src/lib/paginatedFetch.ts:15-48`).
- **Saat anahtarı:** UTC `toISOString().slice(0,13)`. Kodda 5 kopyası var (`GA:93-96`, `HNA:46-48`, `trafoKaybi.ts:22-24`, `BII:78`, `GO:329`). GO'nun üretici dalı farklı bir anahtar kullanıyor (`GO:457-459`).
- **Tahsissiz net:** totalGn = Σgn; netPositiveDraw = Σmax(0, cn − gn); netExcessFeed = Σmax(0, gn − cn) (`GA:582-590`). Aynı döngü çağıranlarda satır içinde de kopyalanmış (`BII:319-333`, `ID:530-544`, `TD:417-434`, `DB:605-614, 1388-1401`).
- **Tahsisli net:**
  - `role = 'source'` ise üretim nötrlenir (`GA:540-545`).
  - `assigned` ise effGn_h = (isSource ? 0 : gn_h) + alloc_h; havuz fazlası `excessTotal` yalnız en düşük öncelikli tesise eklenir (`GA:547-580, 494-507`).
- **Net aile agregaları:** `computeHourlyNetAggregates` (`HNA:93-201`).
  - effGn elle kopyalanmış: `HNA:126-154`; uyarı `HNA:140-141`.
  - wPos = Σ(pos_h·PTF_h) / Σ(PTF'si olan saatlerin pos_h'i).
  - wMahsup benzer şekilde.
  - sumMahsup = max(0, sumCn − sumPos) (`HNA:183-186`).
  - sumOwnGn = tahsis görünümü varsa `ownGnTotal`, yoksa ham Σgn (`HNA:190`).
- **Saatlik net kapısı:**
  - m1 enerji/BTV/mahsup/satış tarafı `CI:262-266`; m1 dağıtım bu kapıya bağlı değil (`CI:331-337`).
  - Net aile her zaman saatlik çalışır; veri yoksa `null` döner ve dağıtıcı uyarı verip Metot 1'e düşer (`HNA:420, 510`; `IM:324-338`).
  - m8 girdisi yoksa hata atar (`IM:308-313`).
- **Çarpan:** yalnız demand'e uygulanıyor. `consumption_hourly` değerlerinin zaten çarpılmış olup olmadığı **doğrulanmadı**.

### 7.2 Talep birleştirme modları

Modlar ve tesis eşlemesi Q16'dan:

| Mod (`ges_plants.tahsis_modu`) | Algoritma | Açık olduğu yer |
|---|---|---|
| `sirali` (öncelikli şelale; bilinmeyen değer de buraya düşer) | Her üretim saatinde kalan üretim öncelik sırasıyla min(kalan, kap_i) olarak dağıtılır; kap_i = max(0, cn − ownGn); kalan → excess (`gesAllocationModes.ts:221-254, 137-146`) | 29 santral, 9 atama (atanan sernolar: 272944, 362071, 52503, 529485, 529488, 583806, 60004, 75550, 99980910) |
| `saatlik_oransal` (havuz, Meram) | r = min(1, src/K); alloc_i = kap_i·r; havuzda own_gn = 0 (`gesAllocationModes.ts:263-306`) | 2 santral; kaynak 10126953 ve 10128583; atananlar 10126953, 10128583, 9062757 |
| `toplam_oransal` (havuz, Kayseri OSB) | T_i = Σkap_i; M = Σmin(src, K); A = `distributeCapped(M, T, T)`; alloc_i(h) = kap_i(h)·A_i/T_i (`gesAllocationModes.ts:393-475, 326-382`; EPS 1e-9, MAX_ITER 64) | 1 santral; kaynak 125013200; atananlar 105013200, 107183100, 107196200 |
| Meram usulü dağıtım | tahsis modu değil; dağıtım kalemi (DAG-4/5): tahsisten bağımsız olarak kendi G'si kullanılır | `dagitim_kendi_veris` = true olan 4 tesis |

**Ek kurallar:**
- Kaynak sayaç `source_serno ?? linked_serno` (`GA:139-159`).
- "Kendi GES'i var mı" sorusu her yerde yalnız `linked_serno` ile soruluyor (`GO:553-558, 616-621, 688-693`, `ID:1281-1287`, `GesSavingsSection.tsx:152-157`). Bkz. S-35.
- t (trafo kaybı) tahsis kapasitesine şu filtreyle giriyor: `trafo_kaybi_saatlik IS NOT NULL AND (dagitim_kendi_veris = false OR override = 7)` (`GA:173-185`).

### 7.3 GES topolojisi

- **`anlik_uretim_kullanimi`:** fatura motoruna girmiyor; yalnız `GO`. false ise arazi dalı (`GO:615-681`); NULL veya true ise sayaç arkası varsayımı (DB kolon yorumu, Q24).
- **Manuel GES:** `ges_providers.name = 'manual'` (`src/lib/ges/manualPlants.ts:14-71`). Fatura girdisine etkisi **doğrulanmadı**; GO tüm aktif santralleri topluyor (`GO:684-693`).
- **"GES olmasaydı" üretim verisi:** inverter tabloları `ges_production_hourly` / `ges_production_daily` (`GO:359-416`). Tahsis ise OSOS `gn` kolonunu kullanıyor (`GA:6-7`).

---

## 8. Hesap yolları ve sapmalar

### 8.1 Yollar

| # | Yol | Giriş | Dağıtıcı? | Metot çözümü | Override | Not |
|---|---|---|---|---|---|---|
| P1 | Dashboard Effect 5 (seçili tesis, M−1) | `DB:870-1290` | evet, `DB:1120` | çözücü `DB:1003-1010` | fail-open (`DB:851-862`) | Snapshot varsa replay ile kısa devre (`DB:907-926`) |
| P2 | Dashboard Effect 6 (tüm tesisler) | `DB:1292-1729` | evet, `DB:1610` | çözücü `DB:1512` | fail-open; **YMH override'sız** (`DB:1685-1699`) | |
| P3 | Fatura sayfası (canlı) + **snapshot yazımı** | `ID:477-1426`; yazım `ID:1131` | evet, `ID:935` | çözücü `ID:727-734` | fail-closed (`ID:498-506`) | Her açılışta koşulsuz `billed` |
| P4 | Alternatif terim | `AlternateTariffInvoiceSection.tsx:164-382` | evet, `:298` | prop (varsayılan 1) | **override yok** | Kayseri'de gizli |
| P5 | GES olmasaydı (4 dal) | `GO:477-879` | evet, `GO:516, 569, 650, 850` | parametre | **override yok** | |
| P6 | Snapshot detay sayfası | `InvoiceSnapshotDetail.tsx:157-166` | evet (`IS:210`) | snapshot damgası | fail-open | |
| P7 | Snapshot replay / recompute | `IS:187-272` | evet | snapshot damgası (`IS:206`) | çağırana bağlı | YMH saklı değer (`IS:266`) |
| P8 | `fetchBilledInvoiceInputs` (admin önizleme, admin yeniden yazım, geriye dönük fatura, GES kartı yedeği) | `BII:259-916` | evet, `BII:812` | çözücü `BII:497` (varsayılan bağlam `admin`) | çağırana bağlı | |
| P9 | Ay içi tahmin | `TD:306-932` (çağıran `ConsumptionDetail.tsx:468-477`) | evet, `TD:741` | çözücü `TD:552` | fail-open | **PTF = 0** (S-02) |
| P10 | Geriye dönük fatura | `backdatedInvoice.ts:400-443` | P8 üzerinden | çözücü | fail-open ama yazıyor | |
| P11 | GES kartları (GesSavingsSection, EnergySoldCard) | `GesSavingsSection.tsx:105-407`, `EnergySoldCard.tsx:166-419` | replay veya P8 | snapshot / çözücü | GesSavings replay'i **override'sız** (`:206`) | |
| P12 | YekdemMahsupDetail | `YekdemMahsupDetail.tsx:210-354` | **hayır** (`calculateYekdemMahsup` doğrudan, `:327`) | **yok** | **yok** | btv_enabled okunmuyor (`:258`) |
| P13 | Raporlar (Fatura Karşılaştırması, GES Tasarruf, Mahsup, PTF, Tüketim) | `src/components/dashboard/reports/*` | Karşılaştırma ve GES Tasarruf: replay; diğerleri motorsuz | snapshot | override'lı | §8.2 |
| P14 | Muhasebe Excel'i | `ID:1354-1407`, `MR` | breakdown'ı yeniden sınıflandırıyor | çözücü | efektif | m1, m2, m5 (`MR:31`) |
| P15 | Reaktif uyarı | `supabase/functions/reactive-alerts/index.ts`, `scripts/reactive-alerts.ts` | hayır (TL hesabı yok, yalnız %) | — | — | RPC `reactive_mtd_totals` (Q18) |
| P16 | MEDAŞ katkı mini hesabı | `medasVerisKesinti.ts:194-254` | hayır (`hesaplaDagitimKendiVeris` doğrudan) | yalnız override === 7 | — | |

`calculateInvoice(` src içinde yalnız dağıtıcıda doğrudan çağrılıyor (`IM:307, 322, 328, 337, 355, 369, 382`). `supabase/functions` içinde fatura hesabı yok. `invoiceHistory.ts` ve `GeneratedInvoicesSection.tsx` var olmayan `invoice_history` tablosunu kullanan ölü kod.

### 8.2 Raporlar ve muhasebe özeti

- **Fatura Karşılaştırması:** yalnız `billed` (`fetchInvoiceComparison.ts:57`), replay ve override.
- **GES Tasarruf:** `billed` + `backdated`, `backdated` öncelikli (`fetchGesTasarrufAnalizi.ts:87, 98-108`). m4'ü dışlıyor (`:194`).
- **Mahsup Performansı:** saklı `yekdem_mahsup` (RPC `monthly_dashboard_series`).
- **PTF Analizi:** Σcn × çıplak PTF; kendi formülü, fatura kalemi değil (`fetchPtfAnalysis.ts:106`).
- **Muhasebe Excel'i** (yalnız m1/m2/m5, yalnız canlı M−1):
  - m1 BLOK 1: mahsupsuz değerler, dağıtım + indirim, BTV + `(E − NE)·btv`.
  - m2/m5 REBASE: brüt taban fiyatı GES olmasaydı `energyUnitPriceApplied`'dan; enerji mahsubu residual (`MR:305-385`).
  - Penguen: mahsup × fatura birimi (`penguenTahakkukView.ts:150-159`).
  - Kapanış |C − totalWithMahsup| ≤ 0.01 (`MR:223, 495-503`).

### 8.3 SAPMA listesi

Her satırda iki taraf da kanıtlı. "Bugünkü etki" sütunu DB'den (Q#), ya da "doğrulanmadı".

| # | SAPMA | Taraf A | Taraf B | Bugünkü etki |
|---|---|---|---|---|
| S-01 | Kayseri dağıtımı sıfırlanmıyor | Dashboard canlı `DB:1061-1062, 1120-1153`, `DB:1562, 1610`; ay içi tahmin `TD:587, 741-782` | Fatura `BII:533, 724`; `ID:798-802, 954` | 9 vhs_kayseri aboneliği (Q6). Dashboard'da yalnız snapshot yokken |
| S-02 | Ay içi tahminin PTF kaynağı | `TD:201-217` önce `ptf_tl_kwh`; `num(null, NaN)` → `Number(null) = 0` sonlu → harita 0'larla dolu (`TD:50-53, 213-215`); `ptfMap.size > 0`, dolayısıyla `monthlyPTF = 0` (`TD:388, 487`) | `BII:359-395` ve `HNA:282-289` `ptf_tl_mwh/1000` | 2026-05'ten itibaren `ptf_tl_kwh` %100 NULL (Q20). m1/m4/m6 ay içi U = Y·KBK + adj; net aile wPos'u `HNA` üzerinden aldığı için etkilenmiyor. Çalıştırarak doğrulanmadı |
| S-03 | m1 aylık PTF üç kaynaktan | `ID:569-579` RPC `monthly_ptf_prev_sub` (cn ağırlıklı, `auth.uid()`, "now − 1 ay", Q18) | `BII:359-395` istemci tarafında `ptf_tl_mwh`; `TD` (S-02) | Formül eşdeğer görünüyor (ikisi de PTF'li saatlerde cn ağırlıklı). RPC `auth.uid()` kullandığı için admin bağlamında başka bir kullanıcının fatura sayfası açılırsa yanlış kullanıcı okunur; bu kullanımın varlığı doğrulanmadı |
| S-04 | PTF yoksa davranış | `ID:576-579` 0 ile devam eder ve snapshot yazar | `DB:879` durur; `BII:389-394` `ok:false` | doğrulanmadı |
| S-05 | YEKDEM yoksa davranış | `ID:583-615` `yekdem_official` tablosuna düşer (tablo yok → hata), satır yoksa 0 | `BII:419-425` `ok:false`; `DB:760-769` null; `GesSavingsSection.tsx:84-102` 0 | `yekdem_official` yok (Q19); 2026-09'da 33 aboneliğin `yekdem_final`'ı boş (Q12) |
| S-06 | Kayseri tavan kapısının anahtarı | canlı `provider !== 'vhs_kayseri'` (`ID:723-724`, `TD:765`, `DB:1144`) | replay `invoice_from !== 'kayseri_osb'` (`IS:243-245`) | **80353388**: `invoice_from` NULL; 2026-07 ve 2026-09 `billed` snapshot'larında replay tavanlı, canlı tavansız (Q22) |
| S-07 | `excludeDistributionCharge` replay'de yok | canlı `CI:289-294` (`ID:954`, `BII:832`) | `IS:212-255` (saklı D'ye dayanıyor) | `dagitim` birim override'ı olan Kayseri ayında ayrışır; bugün böyle override yok (Q21) |
| S-08 | m6 GES olmasaydı mahsup girdisi | `ID:1325` KDV dahil mahsup | `GesSavingsSection.tsx:268, 367`, `SnapshotGesOlmasaydiCard.tsx:182`, `fetchGesTasarrufAnalizi.ts:341` → 0 | 2 m6 tesisi |
| S-09 | m6 mahsubu: toplam sonrası mı, gömülü mü | `DB:1160-1235, 1652-1701`, `TD:789-867` toplam sonrası (`skipsNextMonthYekdemMahsup(6) = false`, `IM:67-69`) | `ID:1054-1068`, `BII:871-890` gömülü; snapshot `yekdem_mahsup = 0` | Toplam eşit (`NM:340-344`), kalem yapısı ve mahsup kartı farklı |
| S-10 | YMH override'ı | E5 override'lı `DB:1210-1230` | E6 override'sız `DB:1685-1699`; YekdemMahsupDetail override, metot ve lisanslı kontrolü yapmıyor (`:310-334`) | yekdem_mahsup override 2 (Q21) |
| S-11 | btv_enabled | tüm yollar `owner_subscriptions.btv_enabled` | YekdemMahsupDetail koşulsuz `btv/100` (`:247-259`); `subscription_settings.btv_enabled` ölü kolon | 7 tesiste btv kapalı (Q6); 5 çelişki (Q9) |
| S-12 | Reaktif eşik karşılaştırması | motor ve istemci `>` (`ID:870-873`, `OSB:105-106`) | edge function ve VPS betiği `>=` (`reactive-alerts/index.ts:42-52`; `scripts/reactive-alerts.ts:58-68`) | sınır değerde |
| S-13 | m8 kapasitif sınırı | motor %20 (`OSB:43`) | ReactiveSection %15 (`ReactiveSection.tsx:15-16`), uyarılar %15, `ID:389, 871` (→ GO girdisi `ID:1339`) | m8'de tesis yok |
| S-14 | GES olmasaydı reaktif girdisi | `ID:874, 1339` override öncesi | `fetchGesTasarrufAnalizi.ts:355`, `GesSavingsSection.tsx:284` override sonrası | reaktif override 3 (Q21) |
| S-15 | Reaktif % paydası | `TD:618-619` `billableKwh` (PTF'li saatler) | diğerleri Σcn (`ID:862-865`) | S-02 nedeniyle bugün PTF boşluğu yok |
| S-16 | Ay içi tahminde tüketim tabanı | `TD:446, 883` `totalConsumption = billableKwh` | net değerler tüm saatlerden (`TD:433-434`) → m1 saatlik mahsubu `CI:420-423` | PTF boşluğu olan saatlerde |
| S-17 | Ay içi tahminde m8 girdileri ölçeklenmiyor | `TD:714-736` (yalnız `meram` ve `ownGnTotal`) | m8 motoru `OSB:79-80, 100-103, 121-125` | m8'de tesis yok |
| S-18 | Ay içi tahmin GES hariç modunda wPos | `TD:722` GES etkili ağırlık | `GO:835` ham tüketim ağırlığı | — |
| S-19 | `on_yil` NULL varsayılanı | replay `?? true` (`IS:226`) | canlı `?? false` (`ID:647`, `BII:450`, `TD:507`, `CI:409`) | eski (20260410 öncesi) snapshot'lar; yalnız GES kartı |
| S-20 | Tarife tarihi | tüm yollar dönem filtresi olmadan (`DB:970-976`, `ID:781-787`, `BII:519-527`, `TD:575-581`, `HNA:657-663`, `medasVerisKesinti.ts:237-243`) | replay saklı birimleri kullanıyor (`unit_price_distribution`, `power_price`, `perakende`; `reaktif_bedel` saklanmıyor, `OV:435-496` örtük birim) | Tabloda dönem kolonu yok (Q8, Q13). Geriye dönük fatura ve admin yeniden yazımı bugünkü tarifeyle |
| S-21 | Snapshot yazıcıları | fatura sayfası her açılışta `billed`, `monthly_ptf_prev_sub` (`ID:1131`) | admin yeniden yazım `BII` istemci PTF'si (`InvoiceOverridesAdmin.tsx:687`); son yazan kazanır | — |
| S-22 | Aynı dönemde billed + backdated | `ID:1131` mevcut backdated kaydı kontrol etmiyor | `backdatedInvoice.ts:97-98, 385-397` "olmamalı" | **101234100 / 2026-09** (Q23) |
| S-23 | Override yükleme hatası | fail-closed: `ID:498-506`, `EnergySoldCard.tsx:191-208` | fail-open: `DB:858-862`, `TD:361-364`, `InvoiceSnapshotDetail.tsx:101-109`; geriye dönük fatura fail-open **ve yazıyor** (`backdatedInvoice.ts:414-426`) | — |
| S-24 | Snapshot'a işlenmiş override'lar | replay öncelik sırası: override > saklı (`NM:605-608`, `CI:215-222`) | saklı alanlar efektif değer (`ID:1140-1143, 1158`); override silinirse saklı eski değer kalır | `unit_price_energy`, `unit_price_distribution`, `reactive_penalty_charge`, `mahsuplasma_unit_price`, `yekdem_gddk` |
| S-25 | YMH replay'de saklı değer | `IS:266` | canlı yeniden hesap `ID:1069-1074` | override değişikliği ancak yeniden yazımla yansır (`InvoiceOverridesAdmin.tsx:684-686`) |
| S-26 | Grafik ile kart | `monthly_dashboard_series` saklı `total_with_mahsup` (`supabase/migrations/20260602_001…:100-110`) | kart: replay + override (`DB:920`) | — |
| S-27 | MonthlyOverviewAdmin | var olmayan kolonlar (`energy_cost`, `kdv_cost`…), saklı `total_invoice`, tip filtresi yok (`MonthlyOverviewAdmin.tsx:30-35, 76-80, 104`) | diğer yüzeyler replay | Q8'deki 81 kolonda bu adlar yok |
| S-28 | m4 GES satış kartı | `InvoiceSnapshotDetail.tsx:277-293`, `GesSavingsSection.tsx:208` `verisFazlaKwh` (replay'de 0) | `ID:2203-2216`, `EnergySoldCard.tsx:274-290` `deriveGesSatisMahsup` (toplam üretim) | 1 m4 tesisi |
| S-29 | GES olmasaydı Kart 2 kesinti tabanı | `ID:1302` basis geçilmiyor | `ID:2215`, `GesSavingsSection.tsx:241, 345` geçiliyor; muhasebe `gesSatisKesintiArgs` kullanmıyor (`MR:445-452`) | 52503 (sold_only) |
| S-30 | GES olmasaydı m4 ve lisanslı kapıları | `GesSavingsSection` m4'ü dışlamıyor, lisanslıyı gizliyor (`:164-171`) | `ID:2229`, `SnapshotGesOlmasaydiCard.tsx:66`, rapor `:194` m4'ü dışlıyor; `ID:1468`, kart, rapor lisanslıyı hesaplıyor | 10124578 (lisanslı), m4 1 tesis |
| S-31 | GES olmasaydı receiver modu kararı | `ID:1290-1291` `role === 'assigned'` | `GesSavingsSection.tsx:196, 350`, `SnapshotGesOlmasaydiCard.tsx:160-161`, `fetchGesTasarrufAnalizi.ts:322-323` `allocatedKwh > 0` | tahsis = 0 olan atanmış tesis |
| S-32 | GES olmasaydı PTF ortalaması | `GO:740, 755-760, 815` PTF'siz saatler 0 TL olarak paydaya giriyor | `HNA:164-171, 184`, `BII:377-395` yalnız PTF'li saatler | eksik PTF saati varsa |
| S-33 | GES olmasaydı ay sınırı | `GO:303-304, 426-427, 699-702` yerel saat dilimi | diğer yollar `dayjsTR` | yalnız TR dışı tarayıcıda |
| S-34 | GES olmasaydı'ya override geçmiyor | `GO:516-535` override argümanı yok; `ID:1316` (enerji efektif) / `ID:1331` (dağıtım doğal) | muhasebe efektif dağıtım (`ID:1377`); `grossUP` daima doğal (`MR:333-341`) | — |
| S-35 | Kendi GES tespiti | yalnız `linked_serno` (`GO:553-558`, `ID:1281-1287`, `GesSavingsSection.tsx:152-157`) | tahsis `source_serno ?? linked_serno` (`GA:139-159`) | `source_serno` dolu santraller |
| S-36 | Yıllık satış hakkı | `yearlySatisHakki.ts:56-66` UTC ay kovası, tahsissiz, aylık max(0, Σgn − Σcn); limit `subscription_settings.satis_hakki` (`EnergySoldCard.tsx:385`) | fatura `verisFazlaKwh` saatlik + tahsis (`CI:429-435`); `GesDetail.tsx:464-477` limiti `ges_satis_hakki.max_satis_kwh`'dan alıyor (tablo var, Q19) | satis_hakki > 0: 2 |
| S-37 | Önceki ay N kaynağı | net aile: herhangi bir metodun billed snapshot'ı, hata yutuluyor (`HNA:360-371`) | m8: yalnız m8 + `osb_enerji_birim_fiyati` dolu (`HNA:565-577`); m7 snapshot'ı t dahil (`IS:588-591`) | — |
| S-38 | Trafo kWh yuvarlama | m1 `trafoKaybi.ts:130` round6 | m7 `trafoKaybi.ts:175` ham; MEDAŞ canlı katkısı m1 fonksiyonunu kullanıyor (`medasVerisKesinti.ts:225-232`) | float gürültüsü kadar |
| S-39 | t tahsiste var, m1 faturasında yok | `GA:173-185, 338-351` kapasite cn + t | `BII:350`, `ID:561` t'siz satırlar | Bugün yok: t > 0 olan 2 tesis de m7 (Q7) |
| S-40 | GES satış kesinti oranı yedeği | `gesSatisDagitimRate.ts:48-50` m8'i sıfırlamıyor | `BII:536-541` m8 → 0 | m8 snapshot'ı yok (Q15) |
| S-41 | Kayseri Ek Bedeller kartı ile m8 | `KayseriEkBedellerCard.tsx:20, 47-57` (taban veriş, KDV 0.2 sabit) | `OSB:121-125, 164` | m1 Kayseri tesisleri |
| S-42 | MEDAŞ katkısında metot tespiti | `medasVerisKesinti.ts:227` override === 7 | çözücü `IM:259-275` | şirket düzeyinde m7 yok (Q2), bugün eşdeğer |
| S-43 | `unit_price_adjustment` | m1 `BII:578`, m7 `NM:475`, GO `GO:821` ekliyor | m2/m3/m5 `NM:478` eklemiyor; DB kolon yorumu "mahsup etkilenmez" diyor, oysa m1 VMH-1 U'yu (adj dahil) kullanıyor (`CI:443`) | m2/m3/m5'te adj ≠ 0 olan tesis 0 (Q10) |
| S-44 | Reaktif uyarı RPC'sinin ay penceresi | `reactive_mtd_totals`: `ts >= date_trunc('month', now() at time zone 'Europe/Istanbul')`; zaman dilimsiz değer, `ts` timestamptz ile karşılaştırılıyor (Q18) | `ReactiveSection.tsx:178-188` `dayjsTR().startOf('month')` | DB `TimeZone = UTC` (Q19), pencere TR 03:00'te başlıyor. PostgREST oturum TZ'si doğrulanmadı |
| S-45 | Net ailede gösterilen enerji birimi | `InvoiceSnapshotDetail.tsx:188-193, 554` `unit_price_energy` "(PTF+YEKDEM)×KBK" | uygulanan `energyUnitPriceApplied` (`NM:844`); `GesSavingsSection.tsx:263` mevcut birim için snapshot birimini kullanıyor | net metot snapshot'ları |
| S-46 | Alternatif terim karşılaştırması | ana fatura override'lı (`ID:1778`) | alternatif override'sız (`AlternateTariffInvoiceSection.tsx:298-334`) | override'lı aylar |
| S-47 | `owner_subscriptions` yedek sorgu | var: `ID:700-717`, `BII:472-484`, `TD:533-546` | yok: `DB:988-1000, 1502-1510`, `AlternateTariffInvoiceSection.tsx:190-198` | doğrulanmadı |
| S-48 | KBK varsayılanı | NULL → 1 (`ID:631`, `BII:443`, `TD:500`) | `GesSavingsSection.tsx:192` `Number(kbk) \|\| 1` (0 → 1); `DB:812-813, 881` hesap yapmıyor | kbk NULL: 2 (Q5) |
| S-49 | Muhasebe m1 + tavan ayı BTV satırı | `MR:396` `(E − NE)·btv`, U ile | motor `CI:460-461` (U − perakende)·btv deltası | m1 2026-07 ve sonrası, muhasebe açık tesis yok (yalnız m2 99980910) |

Bilinçli farklar, sapma sayılmadı:
- BTV matrahının metotlar arası farkı (§3.1).
- Raporların snapshot metot damgasını kullanması (tarihsel sadakat, `IS:206`).
- Muhasebe REBASE'in residual mahsup kullanması (`MR:311-316`).

---

## 9. Override zinciri

Şema `invoice_line_overrides` (`supabase/migrations/20260717_001_create_invoice_line_overrides.sql:6-22`):
- Tekil anahtar `(user_id, serno, yıl, ay, item_key)`; **`invoice_type` yok**, override `billed` ve `backdated`'a birlikte uygulanır.
- Öncelik: `is_excluded` > `amount_override` > `unit_price_override`.
- `item_key` 10 değer (CHECK; `OV:89-100`).
- Bugünkü kullanım Q21'de.

| item_key | m1 / m4 / m6 | m2 / m5 | m3 | m7 | m8 | Aşağı akış |
|---|---|---|---|---|---|---|
| `enerji` birim | girişte U'yu gölgeler (`CI:213-218`) | wPos·KBK yerine (`NM:479-480`) | aynı | U yerine, yuvarlanmadan | P yerine (`OSB:83-88`) | enerji, trafo, NET-1, BTV, VMH/VMK, tavan karşılaştırması, ETV (m8) |
| `enerji` tutar / exclude | yalnız satır (`CI:498`) | yalnız satır (`NM:700`); m5 birleşikte YEK sonradan eklenir | aynı | aynı | `OSB:148` | BTV'ye akmaz; KDV ve toplam değişir |
| `dagitim` birim | DAG-1..4 D (`CI:219-222`) | DAG-6 | DAG-7/8, M2D | DAG-5 yardımcısı | **yok sayılır** | Kayseri m1'de exclude dalı D'yi yok sayar; replay ise saklı efektif D'yi kullanır (S-07) |
| `dagitim` tutar / exclude | `CI:500` (Kayseri'de de uygulanır) | `NM:703` | aynı | aynı | yok | KDV, toplam |
| `btv` tutar / exclude | `CI:501` (tavan deltasından sonra) | `NM:704` | aynı | aynı | ETV `OSB:149` | m6 adder BTV'si yine eklenir (`NM:383`) |
| `reaktif` payload (ri/rc kWh) | çağıranda (`OV:416-433`; `BII:796-810`) | aynı | aynı | aynı | motor içinde (`OSB:99-101`) | ceza enerjisi; snapshot replay `OV:443-496` (saklı ceza 0 ise artıramıyor) |
| `reaktif` tutar / exclude | `CI:502` | `NM:705` | aynı | aynı | `OSB:150-157` (endüktif = toplam) | KDV, toplam |
| `guc` | toplam, base = toplam, aşım 0 (`CI:506-516`) | `NM:707-716` | aynı | aynı | yok sayılır | KDV |
| `trafo` | `CI:499` | `NM:702` | aynı | **yok sayılır** | yok | BTV'ye akmaz |
| `yek` | yok | exclude > tutar > birim (`NM:512-520`); m5 BTV'ye efektif girer | satır efektif, BTV doğal | yok | yok | KDV; m5 BTV |
| `yekdem_mahsup` | YMH-1 (toplam sonrası, `OV:567-641`); m6: gömülü adder | YKF köprüsü (`NM:411-444`) | aynı | **kapalı** (`NM:526-527`) | YKF-8 köprüsü (`OSB:111-117`) | m1 toplam dışı; net/m8 KDV matrahı; replay saklı YMH (S-25) |
| `mahsuplasma` birim | — | — | MB-3 → M2K-3, BTV-3 | MB-3 → F, S2-7, BTV-7 | — | **tutar ve exclude okunmuyor**, ama admin arayüzü bu alanları gösteriyor (`InvoiceOverridesAdmin.tsx:1169-1205`) |
| `yekdem_gddk` | — | — | — | exclude > tutar > `meram.gddk` (`NM:627-637`) | yok sayılır | S2-7, BTV-7 |

Ortak kurallar:
- Tutar override'ları BTV matrahına **akmaz**. Tek doğal zincir birim fiyattır (`CI:475-479`, `NM:656-657`).
- `appliedOverrides` yalnız gerçekten bir şey uygulandığında set edilir (`CI:527-539`, `NM:776-791`, `OSB:167-175`).

---

## 10. Snapshot haritası

### 10.1 81 kolon

Kolon listesi Q8'den. Sınıflar:
- **K** = kalem çıktısı
- **G** = recompute girdisi
- **M** = meta
- **Ö** = ölü (yazılıyor ama okunmuyor, ya da hiç yazılmıyor)
- **F** = yalnız UI yedeği (canlı breakdown null iken okunuyor)

Yazım `IS:497-662`, replay `IS:60-272` (alt ajan satırları; ana noktalar kontrol edildi).

| Kolonlar | Sınıf | Metot bağı / not |
|---|---|---|
| user_id, subscription_serno, period_year, period_month, invoice_type, month_label, has_demand_data, has_yekdem_mahsup, updated_at | M | period_* aynı zamanda dönem kapısı girdisi (`IS:117, 244, 250, 254`) |
| created_at | Ö (kod yazmıyor, okumuyor) | — |
| invoice_method, invoice_from | M + G | motor seçimi (`IS:206`); Kayseri tavan kapısı (`IS:245`) |
| total_consumption_kwh, unit_price_distribution, btv_rate, vat_rate, tariff_type, contract_power_kw, month_final_demand_kw, power_price, power_excess_price, reactive_penalty_charge, reactive_ri_percent, reactive_rc_percent, trafo_degeri, total_production_kwh, perakende_enerji_bedeli, usd_kur, lisansli_satis, on_yil, net_positive_draw_kwh, net_excess_feed_kwh, diger_degerler | G (tümü) | m8 reaktif %'den riKwh türetir (`IS:149-150`); m7 trafo_degeri'ni yok sayar |
| unit_price_energy | G (m1/4/6) / gösterim (net) | net motorlar okumaz (S-45); m8'de P yazılır (`IS:620`) |
| yekdem_mahsup | G (aynen eklenir) + K | net/m6/m8'de 0 yazılır |
| total_with_mahsup | K / recompute hata yedeği (`IS:269-271`) | Dashboard kısa devre kapısı |
| energy_charge, distribution_charge, btv_charge, power_base_charge, power_excess_charge, subtotal_before_vat, vat_charge, total_invoice, trafo_charge, veris_kwh, effective_distribution_unit_price | K / F | `total_invoice` MonthlyOverviewAdmin'de saklı değer olarak okunuyor; `veris_kwh` `detectVerisPresence.ts:39` |
| distribution_adjustment, veris_satis_bedeli, monthly_ptf | **Ö** (yazılıyor, okunmuyor) | — |
| allocated_ges_kwh | G (m3 own_gn yedeği, GES kartları) | `IS:116` |
| ges_satis_dagitim_bedeli | G (GES kartı; recompute listesinde değil) | donmuş kesinti oranı |
| unit_price_adjustment | G (m7) | `IS:81` |
| w_pos, kbk, yekdem_tahmini, prev_sum_pos, prev_yekdem_tahmini, prev_yekdem_gerceklesen | G (net aile; prev_sum_pos m8'de de) | `w_pos` NULL ise replay M1'e düşer (`IS:74`) |
| mahsuplasma_unit_price | G (m3; donmuş) | yalnız m3 yazar (`NM:825-831`) |
| w_mahsup | G (m3, m7) | — |
| monthly_yekdem | G (GES olmasaydı kartı) | yalnız backdated yazar |
| embedded_yekdem_adder | G (m6) | `IS:237-238` |
| trafo_kaybi_saatlik, trafo_kaybi_kwh, yekdem_gddk, yekdem_is_final | G (m7) | m1'de yalnız audit |
| own_gn_kwh | G (m3 2026-09 ve sonrası, m7, m8, MEDAŞ) | koşullu yazım → eski değer kalabilir (A2 notu) |
| osb_enerji_birim_fiyati, osb_fiyat_tahmini, osb_yekdem_fark_birim, osb_iletim_birim, osb_dagitim_birim, osb_cekis_birim, osb_veris_dagitim_birim, osb_reaktif_birim | G (m8) | bugün 0 satır (Q15) |
| dagitim_kendi_veris, medas_veris_birim | G (MEDAŞ) | — |
| medas_veris_kwh, medas_veris_bedeli | K (ayrı belge) | `medasVerisKesinti.ts:168-172` |
| ges_sale_dist_basis | G (GES kartı m3) | — |

Ölü kolon özeti:
- `distribution_adjustment`, `veris_satis_bedeli`, `monthly_ptf` yazılıyor ama okunmuyor.
- `created_at` kodda kullanılmıyor.
- 11 kalem kolonu pratikte yalnız UI yedeği.
- `INVOICE_SNAPSHOT_RECOMPUTE_FIELDS` 57 alan (`IS:276-277`).
- Tabloyu oluşturan `CREATE TABLE` repoda yok, base kolon DDL'i repo dışında (alt ajan; Q8'deki tip ve varsayılanlar canlı DB'den).

### 10.2 Metot bazında recompute için gereken kolonlar

| Metot | Gereken |
|---|---|
| 1 | Ortak G seti + `invoice_from` (tavan) + MEDAŞ (`dagitim_kendi_veris`, `own_gn_kwh`, `medas_veris_birim`) + `yekdem_mahsup`, `diger_degerler`. `net_*` NULL ise aylık yedek (`CI:331-334`) |
| 4 | m1 seti (üretim etkisiz) |
| 6 | m4 seti + `embedded_yekdem_adder` |
| 2 / 5 | `w_pos` (zorunlu), `kbk`, `yekdem_tahmini`, `prev_*`, `total_consumption_kwh`, `net_positive_draw_kwh`, `net_excess_feed_kwh`, `total_production_kwh`, D, `trafo_degeri`, reaktif, güç; m5 için `period_*` |
| 3 | 2 / 5 seti + `w_mahsup`, `perakende`, `mahsuplasma_unit_price`; 2026-09 ve sonrası `own_gn_kwh` (yoksa `allocated_ges_kwh` NULL ise `total_production_kwh`, değilse 0 + uyarı; `IS:114-123`) |
| 7 | 2 / 5 seti + `trafo_kaybi_kwh`, `own_gn_kwh` (SELECT'te bulunmalı, `IS:76`), `trafo_kaybi_saatlik`, `unit_price_adjustment`, `yekdem_is_final`, `yekdem_gddk`, `w_mahsup`, `perakende`; sumCn = `total_consumption_kwh` + `trafo_kaybi_kwh` (`IS:86-87`) |
| 8 | `osb_*` (biri NULL → hata → saklı toplama yedek), `own_gn_kwh`, `prev_sum_pos`, reaktif %, btv, vat |

### 10.3 Metot × dönem snapshot sayıları (Q15)

| Dönem | tip | NULL (eski) | m1 | m2 | m3 | m4 | m5 | m6 | m7 | m8 | toplam |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2025-12 | billed | 9 | | | | | | | | | 9 |
| 2026-01 | billed | 19 | | | | | | | | | 19 |
| 2026-02 | billed | 11 | | | | | | | | | 11 |
| 2026-03 | billed | 32 | | | | | | | | | 32 |
| 2026-04 | billed | 19 | | | | | | | | | 19 |
| 2026-05 | billed | 36 | | | | | | | | | 36 |
| 2026-05 | backdated | | | | 1 | | | | | | 1 |
| 2026-06 | billed | 23 | 18 | 1 | 2 | 1 | | | | | 45 |
| 2026-06 | backdated | | | 1 | | | | | | | 1 |
| 2026-07 | billed | | 31 | 3 | 3 | 1 | 1 | 2 | | | 41 |
| 2026-08 | billed | | 32 | 2 | 3 | 1 | 1 | 2 | | | 41 |
| 2026-08 | backdated | | 1 | | | | | | | | 1 |
| 2026-09 | billed | | 32 | 1 | 4 | | 1 | 2 | 2 | | 42 |
| 2026-09 | backdated | | 1 | | | | | | | | 1 |

- 149 satırda `invoice_method` NULL; replay bunlara Metot 1 uygular (`IM:104-110`).
- m3 satırlarının hepsinde `w_pos` ve `mahsuplasma_unit_price` dolu.
- m7 satırlarında `mahsuplasma_unit_price` boş; replay formülle hesaplar.
- m4 ve m6 satırlarında da `w_pos` dolu (Q15b).
- Doluluk ayrıntısı Q15b'de.

---

## 11. Test kapsamı

Koşulan betikler:

| Komut | Sonuç | Not |
|---|---|---|
| `npm run check:invoice-methods` | 419 / 0 geçti | Alt ajan kuraldan sapıp betiği **3 kez** koştu. Saf betik, sonuç aynı |
| `npm run check:muhasebe` | 190 / 0 | |
| `npm run check:ges-modes` | 148 / 0 | |
| `npm run check:dagitim-kv` | 113 / 0 | Harness shim'i `.env` ile service-role istemcisi kuruyor; yazma ve RPC engelli, istek atılmadığı alt ajanın kod okumasına dayanıyor (`scripts/shims/supabaseService.ts:22-60`) |
| `npm run check:method-override` | 26 / 0 | Aynı shim notu |
| `check-invoice-method-snapshots.ts`, `compare-*.ts` | **koşulmadı** | DB'ye bağlanıyorlar |

### 11.1 `check-invoice-methods.ts`: 33 bölüm

27 başlık; bunların 3'ü tesis döngüsü ve her biri 3 kez basılıyor. 419 assert.

| # | Bölüm (`scripts/check-invoice-methods.ts`) | Metot | Doğrulanan kalemler | Tolerans | Dayanak |
|---|---|---|---|---|---|
| 1 | `:100-157` | m3 | birim, enerji, dağıtım, M2D, MB-3 (1,823754), M2K, Muhtelif-2 net, YKF = 0, BTV, `yek` override BTV'yi değiştirmiyor | ±1e-5…±5 | 52503, Haziran 2026 Trepaş faturası (fatura no yok). BTV değeri motor çıktısı |
| 2 | `:159-202` | m2 | yalnız enerji birimi, dağıtım, YEK, YKF = 0, BTV, `yek` exclude | ±1e-5…±5 | 99980910, Haziran 2026 Uludağ faturası; Y faturadan geri çözülmüş (yarı dairesel) |
| 3 | `:204-282` | m5 (+m2) | enerji, YEK, BTV, ara toplam, KDV, toplam; m5 BTV − m2 BTV = YEK × %1; `yek` override'ları | ±0,01–0,05 | "kullanıcı doğrulama örneği 2026-08", serno yok; girdiler hedeften geri çözülmüş |
| 4 | `:283-349` | m5 | birleşik YEK: kapı, satırlar, bit-identiklik, override etkileşimi | ±1e-9 | 3 numaralı testten türetilmiş |
| 5 | `:352-375` | m3 | `calculateYekFarki` 1.099.065,83 | ±1 | Trepaş faturası (serno ve dönem yok), sentetik ayrım |
| 6 | `:377-498` | m3 (+m2) | YKF override zinciri | ±0,01–1 | sentetik |
| 7 | `:500-524` | m1 | enerji, dağıtım, güç, reaktif. **BTV ve toplam assert edilmiyor** (`:522-523`) | ±0,01–0,5 | gerçek fatura yok; değerler "ilk çalıştırmada üretildi" |
| 8 | `:526-570` | m2 | güç (çift terim) | ±0,5 | 99980910 limiti; demand sentetik |
| 9 | `:572-620` | m1/m2 | lisanslı yönlendirme (totoloji içeriyor) | ±0,01 | sentetik |
| 10 | `:622-683` | m4 (+m1) | enerji, dağıtım, BTV, trafo, ara toplam, VMH = 0 | ±0,001–0,5 | sentetik; m4 dalı aynalanmış (`:629-634`) |
| 11 | `:685-718` | m3 | alternatif terim YKF taşıma | ±0,5–1 | sentetik |
| 12 | `:720-805` | m1 | 2K tavanı: kapı, VMH birim/tutar, BTV deltası, perakende yok | ±1e-12…±0,01 | sentetik |
| 13 | `:807-885` | m6 (+m1 YMH) | gömme, eşdeğerlik, dağıtım, BTV | ±0,001–0,01 | sentetik; m6 dalı aynalanmış |
| 14 | `:887-1040` | m7 tahsis | havuz tahsisi 3 tesis | ±0,01 | As Beton Ağustos Excel'i + `scripts/fixtures/ptf-2026-08.json` |
| 15–17 | `:1045-1084` (×3) | m7 | wPos/wMahsup, C/N/G, U, enerji, F, S2, dağıtım, ETV, ara toplam, KDV, toplam, yarım dağıtım | ±5e-7 birim / ±0,2 TL | MEPAŞ Ağustos 2026 faturaları (3 fatura no; serno eşlemesi doğrulanmadı) |
| 18 | `:1086-1125` | m7 | t = 1,12 ızgara ve tahsis, trafo 833,28 | ±1e-6 | fatura TRFKYB |
| 19 | `:1127-1173` | m7 yardımcıları | trafoKaybi birimleri | ±1e-12 | sentetik |
| 20 | `:1175-1221` | m7 | GDDK, enerji, dağıtım, mahsuplaşma override'ları, adj, etkisiz override'lar | ±1e-9 | 15 numaralı testten türetilmiş |
| 21 | `:1225-1328` | m7 | Eylül fixture hizası, havuz fazlası | ±0,01 | `scripts/fixtures/meram-asbeton-2026-09.xlsx` |
| 22–24 | `:1330-1419` (×3) | m7 | saatlik mahsup, C/M/N, U, enerji, F, dağıtım, ETV, KDV dahil toplam, MEDAŞ bedeli | ±0–0,05 | Meram Eylül Excel'i |
| 25 | `:1423-1485` | m8 | başlık (assert yok) | — | Ağustos 2026 OSB bildirimi |
| 26–28 | `:1486-1505` (×3) | m8 | aktif enerji, reaktif, OSB-1..4, ETV, ara toplam, KDV, toplam, YKF-8 = 0 | ±0,02 | 105013200, 107183100, 107196200 Ağustos 2026 |
| 29 | `:1507-1567` | m8 | sınırlar, hatalar, override'lar, YKF-8 köprüsü | ±1e-6 | türetilmiş |
| 30 | `:1570-1664` | m3 | bölünmüş dağıtım, TGD-3, M2D = 0, GES kartı, dönem kapısı | ±0,02 | 117279, Eylül 2026 Trepaş ("kuruşuna", fatura no yok) |
| 31 | `:1666-1713` | m3 kartı | `sold_only` | ±1e-6 | türetilmiş |
| 32 | `:1715-1722` | — | `parseGesSaleDistBasis` | tam | — |
| 33 | `:1724-1747` | m3 kartı | 52503 Eylül sold_only ve total_veris kesinti/net | ±0,005 | 52503 Eylül 2026 |

Diğer betikler:
- `check-muhasebe-report.ts`: S1–S7 m1/m2 senaryoları ve Penguen 8–10. m2'nin gerçek toplamları burada assert ediliyor (S6, S6b). **m5 senaryosu ve m1 tavan senaryosu yok.**
- `check-dagitim-kendi-veris.ts`: DAG-4, MDS-1, roundHalfUp; Eylül 2026 MEDAŞ golden değerleri (4 tesis).
- `check-method-override.ts`: çözücü ve m7 dağıtıcısı.
- `check-invoice-method-snapshots.ts`: sayısal assert yok; DB sağlık kontrolleri yapıyor (koşulmadı).

### 11.2 Testi olmayan kalem × metot hücreleri

| Metot | Testsiz hücreler |
|---|---|
| m1 | `kdv.tutar`, mutlak `toplam` ve `btv` (golden yalnız ekrana basıyor), `ges_satis.kesinti` (yalnız MEDAŞ), YMH-1 override yolu (yalnız formül) |
| m2 | `kdv`, `trafo`, `reaktif`, VMK-N, `ges_satis`; IM içinde mutlak enerji ve toplam (yalnız muhasebe testinde) |
| m3 | `kdv`, `trafo`, `reaktif`, `guc`, mutlak `toplam`, GES olmasaydı, muhasebe |
| m4 | `kdv`, `reaktif`, `guc`, YMH-1, `ges_satis` (GSK-4), mutlak enerji; gerçek dağıtıcı dalı (yalnız aynalama) |
| m5 | `reaktif`, `guc`, YKF-1, gerçek `trafo`, mutlak `dagitim`, `ges_satis`, muhasebe (m5 dalı `MR:323-326, 354-355` testsiz) |
| m6 | `kdv`, `reaktif`, `guc`, `trafo` tutarı, `ges_satis`; gerçek dağıtıcı dalı (yalnız aynalama) |
| m7 | `reaktif`, `guc`, `ges_satis` |
| m8 | `ges_satis` (GSD-0) |
| Tümü | `calculateGesOlmasaydi` (P5) hiç çağrılmıyor; ay içi tahmin (P9), Dashboard (P1/P2) ve replay yolu (P7, yalnız `check-dagitim-kv` §9'da m1 için) testsiz |

---

## 12. Açık sorular ve tutarsızlıklar (yalnız tespit)

**Sabit kodlanmış değerler**

1. **`0.133` USD/kWh üç kopya:** `CI:115`, `NM:46` (yorum `:44-45` "birlikte güncellenmeli"; yorumdaki "calculateInvoice.ts:73" satır referansı eski), `src/lib/ges/gesUretimSatisi.ts:43` (export ediliyor, diğer ikisi kullanmıyor). Ayrıca muhasebe notunda düz metin (`MR:465`) ve backfill SQL'inde (`supabase/migrations/20260602_002…:85`).
2. **Reaktif RI %20 / RC %15** istemcide en az 8 kopya: `ID:388-389`, `ReactiveSection.tsx:15-16`, `OV:103-104`, `BII:66-67`, `TD:608-609`, `DB:928-929, 1310-1311`, `AlternateTariffInvoiceSection.tsx:243-244`. Edge function ve VPS betiğinde satır içinde ayrıca var. **m8 RC %20** "OSB teyidi bekleniyor" (`OSB:41-43`).
3. **Diğer sabitler:** KDV 0.2 (`KayseriEkBedellerCard.tsx:20`); demand × 1.1 (`AlternateTariffInvoiceSection.tsx:287`); EPS 0.5 TL (`:499`); kbk → 1; muhasebe toleransı 0.01; önbellek 5 dk (4 yerde).

**Varsayımlar ve TODO'lar**

4. "VARSAYIM": net ailede trafo semantiği (`NM:490`) ve güç (`NM:670`).
5. Eskimiş mahsuplaşma yorumu: "Default T-0 … Temmuz faturasıyla test edilecek" (`NM:592-595`), oysa varsayılan artık formül (`NM:609-611`).
6. `CI:364` "Trafo BTV hesabına dahil edilmez" diyor, kod dahil ediyor (`CI:375`).

**Eskimiş açıklamalar**

7. DB kolon yorumları kodla çelişiyor:
   - `trafo_kaybi_saatlik` "YALNIZ Metod 7" diyor; kod m1'de de uyguluyor (`trafoKaybi.ts:108-139`, Q24).
   - `unit_price_adjustment` "mahsup etkilenmez" diyor; m1 VMH-1 U'yu (adj dahil) kullanıyor (`CI:443`).
8. `invoice_methods.description` m2 ve m3 için "detaylar kod tarafında tanımlanacak" diyor (Q1).
9. `MR:20-22` "yalnız Metot 1" diyor, kod `[1, 2, 5]`. `scripts/check-invoice-methods.ts:2` başlık yorumu eski. `RecomputeRow` yorumundaki alan listesi eski (`IS:40-46`).

**Veri durumu**

10. **Metot 8 tamamen kodlanmış ama devrede değil** (`kayseri_osb = 1`, Q2). `osb_aylik_fiyatlar`'da tek satır var (2026-08, Q14). Geçişte `diger_degerler` çift sayım riski not edilmiş (bellek notu; recompute m8'de de `diger_degerler` ekliyor, `IS:267`).
11. **`btv_enabled` iki tabloda** (§4). Taşıma migration'ı eski kolonu düşürmemiş; dokümanlar "kolon kaldırıldı" diyor (`docs/files/porteco-01-genel-mimari.md:508`). DB'de 5 çelişki var (Q9).
12. **`ptf_tl_kwh` kolonu 2026-05'ten beri boş** (Q20). Ay içi tahmin bu kolonu tercih ediyor (S-02). Kolonu dolduran kod bu repoda yok (`epias_ptf_before_write` yalnız mwh/usd/eur dolduruyor, Q18).
13. **Bu repoda olmayan kod:**
    - `consumption_hourly` ve `ges_production_*` tablolarını yazan ve `epias_ptf_hourly`'yi besleyen kod aril-sync tarafında: **bu repoda yok, kontrol edilmedi.**
    - Reaktif edge function cron'u ile VPS betiğinden hangisinin canlıda çalıştığı doğrulanmadı.

**Belirsiz davranışlar**

14. `monthly_ptf_prev_sub` ve `get_my_billing_integrations` `auth.uid()` kullanıyor (Q18). Admin bağlamında fatura sayfası açılırsa ne olacağı doğrulanmadı.
15. Aynı serno iki kullanıcıda (101234100, 109900908): override, snapshot ve tahsis kullanıcıya göre ayrılıyor; tasarım gereği mi, doğrulanmadı.
16. `mahsuplasma` override'ının tutar ve exclude alanları admin arayüzünde görünüyor ama motor bunları okumuyor (§9).
17. Snapshot'ta koşullu yazılan kolonlar (`own_gn_kwh`, `osb_*`, `trafo_kaybi_*`, `monthly_*`) metot ya da bayrak değişince eski değeriyle kalıyor (`IS:575-582`). `own_gn_kwh`, m3 yedeği ve MEDAŞ yolunda metot kapısı olmadan okunuyor.

---

## Ek A · Strateji adayları (yalnız gözlem)

| Kalem | Varyant (kısa ad) | Kullanan metot(lar) | Ayıran parametre |
|---|---|---|---|
| dağıtım | aylık sade net (net üretici: yarım; tüketici: veriş/2 kredi) — DAG-1 | m1 | mahsuplu, bayraksız, Kayseri değil |
| dağıtım | brüt × D, mahsupsuz — DAG-2 / DAG-9 | m1 lisanslı, m4, m6 | `lisansli_satis`; metot (üretim sıfırlama) |
| dağıtım | sıfır — DAG-3 | m1 Kayseri | `provider = vhs_kayseri` |
| dağıtım | kendi verişiyle yarım, round6 / round2 — DAG-4 / DAG-5 | m1 (bayraklı), m7 (her zaman) | `dagitim_kendi_veris`; metot |
| dağıtım | brüt sumCn × D — DAG-6 | m2, m5 | metot |
| dağıtım | saatlik net sumPos × D + Muhtelif-2 — DAG-7 | m3, 2026-09 öncesi | dönem |
| dağıtım | Σcn − kendi Σgn, + ayrı GES dağıtım faturası (D/2) — DAG-8 + TGD-3 | m3, 2026-09 ve sonrası | dönem |
| dağıtım | OSB bileşenleri (iletim / OSB dağıtım / çekiş / veriş) — DAG-10 | m8 | üretim tesisi (G > 0) |
| enerji birimi | (PTF_cn + Y)·KBK + adj — EB-1 | m1, m4, m6 | — |
| enerji birimi | wPos·KBK, YEK ayrı — EB-2 | m2, m3, m5 | — |
| enerji birimi | round6((wPos + Y)·KBK + adj) — EB-7 | m7 | — |
| enerji birimi | OSB aylık fiyatı — EB-8 | m8 | — |
| enerji tabanı | brüt Σcn + veriş mahsup satırı (−) | m1 | saatlik net kapısı |
| enerji tabanı | net sumPos (örtük mahsup) | m2, m3, m5, m7, m8 | — |
| YEK | ayrı satır | m2, m3, m5 (2026-08 öncesi) | — |
| YEK | enerjiye katlı | m5 (2026-08 ve sonrası), m7 (birimde) | dönem; metot |
| önceki dönem YEKDEM | toplam sonrası, KDV dahil — YMH-1 | m1, m4 | — |
| önceki dönem YEKDEM | KDV matrahında kalem — YKF-1 / YKF-8 | m2, m3, m5, m8 | — |
| önceki dönem YEKDEM | enerjiye gömülü — GYD-6 | m6 | — |
| önceki dönem YEKDEM | yok | m7 | — |
| mahsup kredisi | VMH-1 (U, tavanlı) | m1 | 2026-07 dönemi, Kayseri |
| mahsup kredisi | Muhtelif-2 kredisi (perakende − maliyet makası) | m3 | — |
| mahsup kredisi | Satır 2 F + GDDK | m7 | — |
| BTV matrahı | net enerji + trafo | m1 | lisanslıda trafo hariç |
| BTV matrahı | enerji + trafo | m2 | — |
| BTV matrahı | + YEK_doğal − kredi | m3 | — |
| BTV matrahı | + YEK_efektif | m5 | — |
| BTV matrahı | + Satır 2 | m7 | — |
| BTV matrahı | brüt C × P | m8 | — |
| BTV matrahı | + adder | m6 | — |
| reaktif | çağıranda 20 / 15 | m1–m7 | — |
| reaktif | motor içinde 20 / 20 | m8 | — |
| trafo kWh | aylık sabit | m1 (t yoksa), m2–m6 | `trafo_degeri` |
| trafo kWh | t × saat, round6 | m1 | `trafo_kaybi_saatlik` |
| trafo kWh | saatlik satırlara t | m7 | `trafo_kaybi_saatlik` |
| GES satış kesintisi | u2 / u1 oranı | genel | `lisansli_satis` |
| GES satış kesintisi | 0 | m8 | — |
| GES satış kesintisi | D/2 × (Σgn ya da satılan) | m3, 2026-09 ve sonrası | `ges_sale_dist_basis` |
| GES satış kesintisi | MEDAŞ katkı toplamı | bayraklı host | — |
| tahsis | sıralı şelale | — | `tahsis_modu` |
| tahsis | saatlik oransal havuz | — | `tahsis_modu` |
| tahsis | toplam oransal sınırlı havuz | — | `tahsis_modu` |

---

## Okunan dosyalar

**Doğrudan:**
- `src/lib/invoiceMethods.ts`, `src/components/utils/calculateInvoice.ts`, `calculateInvoiceNetMethods.ts`, `calculateInvoiceOsb.ts`, `dagitimKendiVeris.ts`
- `src/lib/btvToggle.ts`, `src/lib/paginatedFetch.ts` (100-147)
- `src/components/utils/calculateInvoiceToDate.ts` (190-249, 372-449 ve grep)
- `supabase/migrations/20261020052404_update_invoice_method_override_comment.sql`
- grep: `btv_enabled`, `unit_price_adjustment`, `distribution_tariff_official`, `invoice_methods`, `vhs_kayseri`, `TODO|VARSAYIM`, serno sabitleri

**Alt ajanlar üzerinden** (kanıt satırları onların okumasından):
- Fatura yolu: `Dashboard.tsx`, `InvoiceDetail.tsx`, `InvoiceSnapshotDetail.tsx`, `invoiceDetail/*` (AlternateTariffInvoiceSection, MuhasebeModal), `GeneratedInvoicesSection.tsx`, `shared/GesSavingsSection.tsx`, `shared/SnapshotGesOlmasaydiCard.tsx`, `EnergySoldCard.tsx`, `ReactiveSection.tsx`, `KayseriEkBedellerCard.tsx`, `YekdemMahsupDetail.tsx`
- Yardımcılar: `billedInvoiceInputs.ts`, `backdatedInvoice.ts`, `invoiceHistory.ts`, `invoiceSnapshots.ts`, `invoiceOverrides.ts`, `gesAllocation.ts`, `gesAllocationModes.ts`, `hourlyNetAggregates.ts`, `trafoKaybi.ts`, `yearlySatisHakki.ts`, `calculateGesOlmasaydi.ts`, `src/lib/ges/*`
- Raporlar: `reports/*`
- Admin: `InvoiceOverridesAdmin.tsx`, `MonthlyOverviewAdmin.tsx`, `AdminUsersPage.tsx`
- Sunucu ve betikler: `supabase/functions/reactive-alerts/index.ts`, `scripts/reactive-alerts.ts`, `scripts/check-*.ts`, `scripts/compare-*.ts`, `scripts/shims/*`, `scripts/tsconfig.harness.json`
- SQL: ilgili `supabase/migrations/*` (invoice_snapshots ALTER'ları, invoice_line_overrides, muhasebe, reactive, monthly_dashboard_series), `supabase/data-fixes/*`

## Atılan SELECT'ler (MCP `execute_sql`, proje `umckzgfxucdbukbiidbd`)

| # | Sorgu |
|---|---|
| Q1 | `select m.* from invoice_methods m order by 1` |
| Q2 | `select key, display_name, method_id from invoice_companies order by method_id, key` |
| Q3 | `information_schema.columns` — `invoice_companies`, `invoice_methods` |
| Q4 | efektif metot dağılımı: `owner_subscriptions` ⟕ `subscription_settings` ⟕ lateral `user_integrations(invoice_from)` (yalnız `invoice_from` kolonu) ⟕ `invoice_companies`; `coalesce(override, method_id, 1)` GROUP BY |
| Q5 | `subscription_settings` kolon bazında `COUNT … GROUP BY` (on_yil, lisansli_satis, dagitim_kendi_veris, ges_sale_dist_basis, anlik_uretim_kullanimi, btv_enabled, invoice_method_override, terim, gerilim, tarife, muhasebe_*, alerts_enabled, is_hidden, active, trafo_*, unit_price_adjustment, satis_hakki, kbk, guc_bedel_limit) |
| Q6 | `owner_subscriptions` dağılımı (btv_enabled, multiplier, provider, data_source, power_source, is_production_wiring) + iki tablo btv çelişkisi + `subscription_settings` satırı olmayan abonelik |
| Q7 | özel bayraklı tesisler: serno, provider, invoice_from, efektif metot ve ayar kolonları (kişi verisi seçilmedi) |
| Q8 | `information_schema.columns` — `invoice_snapshots` (81 kolon, tip, varsayılan) |
| Q9 | btv çelişkisi (Q6 içinde) |
| Q10 | efektif metot × (upa ≠ 0, trafo > 0, çift terim, kbk NULL) |
| Q11 | `select provider, invoice_from, active, count(*) from user_integrations group by 1,2,3` (kimlik/şifre kolonu seçilmedi) |
| Q12 | `subscription_yekdem` dönem bazında doluluk (yekdem_value, yekdem_final, diger_degerler, usd_kur) |
| Q13 | `distribution_tariff_official` terim × gerilim × tarife: btv, kdv min/max, doluluk |
| Q14 | `osb_aylik_fiyatlar`, `kayseri_ek_bedeller`, `demand_monthly` sayımları |
| Q15 | `invoice_snapshots` metot × tip × dönem sayımları |
| Q15b | `invoice_snapshots` invoice_from × metot kolon doluluğu (w_pos, net_*, own_gn, mahsuplasma, embedded, dkv, medas, osb, has_ym, diger, gsdb, monthly_*) |
| Q16 | `ges_plants` × `ges_mahsup_assignments`: tahsis_modu, is_active, santral ve atama sayısı, serno listeleri |
| Q17 | `pg_proc` public fonksiyon listesi |
| Q18 | `pg_get_functiondef`: `monthly_ptf_prev_sub`, `get_my_billing_integrations`, `reactive_mtd_totals`, `guard_subscription_settings_columns`, `tr_num`, `epias_ptf_before_write` |
| Q19 | `to_regclass` (`yekdem_official`, `consumption_daily`, `ges_satis_hakki`, `monthly_yekdem`), `current_setting('TimeZone')` |
| Q19b | `information_schema.columns` — `consumption_hourly`, `ges_plants` (seçili kolonlar) |
| Q19c | `pg_trigger` — fatura tablolarındaki tetikleyiciler |
| Q20 | `epias_ptf_hourly` 2026 aylık doluluk (`ptf_tl_kwh` ve `ptf_tl_mwh`) |
| Q21 | `invoice_line_overrides` item_key bazında sayım, tür ve dönem aralığı, sernolar |
| Q22 | metotlu ama `invoice_from` NULL snapshot'lar + 2026-07 ve sonrası vhs_kayseri snapshot'ları (serno, dönem, tip, metot) |
| Q23 | aynı dönemde `billed` + `backdated` çiftleri |
| Q24 | `col_description` — `subscription_settings` seçili kolon yorumları |

Fonksiyon çağrısı yapılmadı (RPC yok); yalnız tanımlar okundu. `user_integrations`'tan `aril_user`/`aril_pass` seçilmedi; e-posta, telefon ve kişi adı sorgulanmadı.
