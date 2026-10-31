Kural motorunun ilk tahmini elle gözden geçirildi. Hiçbir V3 değeri düzeltilmedi. V4 karşılaştırmasında esas alınacak referans `v3_output` (V3'ün bugünkü çıktısı); saklı snapshot, ancak aşağıda "geçerli" sayılan vakalarda ikinci bir referanstır.

**1. Snapshot yanlış tesisin girdileriyle yazılmış (3 vaka, V3 veri hatası).**
- `10128583_2026-08`: saklı Σcn 45.186,72 kWh, 10126953'ün saklı Ağustos değeriyle aynı. Bilinen "Ağu 2026 10128583" hatası.
- `105013200_2026-08`: saklı Σcn 76.789,08, 107183100'ün Ağustos tüketimiyle aynı.
- `107183100_2026-09`: saklı Σcn 3.881,68, 105013200'ün saklı Eylül değeriyle aynı.

AYTEKS satırları 2026-10-02 08:33–08:34'te saniyeler arayla yazılmış. Ağustos satırı o tarihte M-2 olduğu için fatura sayfası onu yazamaz; büyük olasılıkla admin yeniden yazımı (`InvoiceOverridesAdmin.tsx:687`) ile tesis değiştirilirken oluşmuş. Bu üç saklı satır ilgili tesisin faturası değildir; V4 testinde saklı değerle karşılaştırılmamalıdır. Bugün `snapshotParamsFromEngine` içindeki uyuşmazlık koruması (`invoiceSnapshots.ts:751-755`) bu yazımı engelliyor.

**2. Metot değişimi (14 damgalı vaka): fark beklenen.**
- As Beton (10126953, 10128583, 9062757: 2026-06…09; 9034081 2026-08 backdated): saklı m1, bugün m7. Neden 2026-10-14'te verilen `invoice_method_override = 7`.
- 75421 (2026-07) ve 75550 (2026-06 backdated): saklı m2 (`uedas`), bugün m5 (`ipragaz`). Tesisin şirket eşlemesi değişmiş.

Bu vakalarda saklı satır eski metodun faturası; `v3_output` ise V3'ün bugün aynı dönem için kestiği m7/m5 faturası.

**3. Enerji birimi yazımdan sonra değişmiş (ENERGY_UNIT_CHANGED, 36 damgalı vaka).**
- **S-03 ile ilgisi yok.** `monthly_ptf_prev_sub` RPC'si ile istemci PTF'si (`billedInvoiceInputs.ts:359-395`) aynı formül (PTF'li saatlerde cn ağırlıklı). 367513/2026-09 için RPC formülü bugünkü veriyle SQL'de 3,021329 verdi; bu, istemci değeriyle birebir.
- **Ortak kaymalar YEKDEM revizyonuna işaret ediyor.** 2026-09'da 5 tesiste (367513, 367519, 369760, 72019, 72023; iki farklı kullanıcı) (PTF+YEKDEM) farkı birebir −0,136146 TL/kWh. 2026-08'de 5 tesiste (211531, 367513, 367519, 369760, 560908) birebir −0,055147. PTF farkı her tesisin tüketim profiliyle ağırlıklandığı için tesisten tesise değişirdi. Bu yüzden bu iki küme büyük olasılıkla `subscription_yekdem.yekdem_value` tahmininin snapshot yazıldıktan sonra tek tip revize edilmesinden kaynaklanıyor (367513'te bugün Y = 0,444994; yazım anında 0,581140 olmalı). `subscription_yekdem` sürümlenmediği için kesin kanıt yok.
- **Tesise özgü küçük farklar** (−0,02…+0,005) cn ağırlıklı PTF'nin, yazım anındaki eksik ya da sonradan düzeltilmiş saatlik veriyle hesaplanmasına uyuyor (S-21). Fatura sayfası M-1'i açıldığı andaki veriyle yazıyor.
- **Büyük tutarlar:** 72019 ve 72023 (2026-09) ≈ −106 bin ve −110 bin TL; 367513 (2026-09) ≈ −47 bin TL.

**4. Ayar değişimi (SETTINGS_CHANGED, 17 damgalı vaka).**
- 78255 (2026-07/08): `unit_price_adjustment` 0 → −0,1. Fark −181 bin ve −153 bin TL.
- 559497 (2026-08): `trafo_degeri`.
- 117279 (2026-07): `kbk`.
- 367338 (2026-06): adj ve `kbk`.
- 63836 (2026-07): terim çift → tek. Güç bedeli 106.727,75 TL → 0; D 1,070498 → 1,182457 (S-20).
- As Beton vakalarında trafo ve KBK, metot değişimiyle birlikte geliyor.

**5. Tarife ve BTV (TARIFF_CURRENT_ONLY, 4 damgalı vaka).**
- 51473 (m6, 2026-07/08) ve 52503 (m3, 2026-06): `btv_rate` 0,01 → 0. BTV açma/kapama durumu yazımdan sonra değişmiş (S-11).
- 52503'te ayrıca `ges_sale_dist_basis` `total_veris` → `sold_only` (2026-10-16 veri SQL'i) ve `yekdem_mahsup` override'ı var.

**6. Sonradan girilen YEKDEM (YEKDEM_LATER, 39 damgalı vaka).**
- m1'de `yekdem_mahsup` farkı: önceki ayın `yekdem_final` değeri snapshot'tan sonra girilmiş ya da değişmiş (S-25).
- Net metotlarda `yekdem_tahmini` değişmiş: 99980910 (m2, 2026-06/07) ≈ 6,6 bin TL; 99923360.

**7. Saatlik veri revizyonu (HOURLY_CHANGED, 21 damgalı vaka).** Meram/As Beton, AYTEKS ve 10124578'de Σcn yazımdan sonra değişmiş (OSOS geç veri ya da düzeltme). Reaktif yüzdeleri de buna bağlı olarak oynuyor (REACTIVE_CHANGED).

**8. Kod yazımdan sonra değişmiş (CODE_CHANGED_SINCE_WRITE, 6 damgalı vaka).** Saklı çıktı kolonları, saklı girdilerin bugünkü kodla replay'iyle uyuşmuyor; replay ile yeniden hesap ise birebir aynı.
- Örnek 278046 ve 898774 (2026-07, m1): BTV ve ara toplam farkı. Temmuz 2026'dan itibaren geçerli m1 mahsup perakende tavanının BTV deltasının, bu satırlar yazıldıktan sonra devreye girdiğiyle uyumlu.

**9. Replay yolu ayrışması: S-06 (1 vaka).**
- `80353388_2026-09`: girdiler ve kolonlu kalemler birebir aynı. Yalnız veriş mahsup bedeli farklı: replay 2.207,45 TL, canlı 2.514,16 TL.
- Sebep: replay, Kayseri tavanını `invoice_from` (NULL) ile açıyor (`invoiceSnapshots.ts:243-245`); canlı yol ise `provider = vhs_kayseri` ile kapatıyor.
- V3 bu tesis için uyarı da basıyor: "vhs_kayseri provider'ına karşılık entegrasyon yok — Metod 1".

**10. Eski snapshot'lar (LEGACY, 122 vaka).** 2025-12…2026-06 arasındaki metot damgasız satırları eski kod ve backfill migration'ları yazdı. Farkların çoğunda dağıtım (tarife ve net mahsup kuralı), enerji birimi ve önceki dönem mahsubu birlikte oynuyor. V4 için asıl referans `v3_output`.

**11. Kopya hesaplar.** Dört serno iki kullanıcıda görünüyor: 101234100, 109900908, 360013, 367389 (matris belgesi yalnız ilk ikisini biliyordu).
- 101234100'de iki kullanıcı birebir aynı sonucu veriyor (2026-06 ve 2026-07'de aynı Δ).
- 360013 2026-07'de iki kullanıcının saklı satırları farklı: Δ 71,82 ve 3.307,38 TL.
- Kapsam sayıları kopyalı ve kopyasız olarak §1–§2'de.

**12. V3'ün kendi uyarıları** (`v3_output.console`):
- 12 vakada "sepas provider'ında birden fazla entegrasyon — ilk kayıt kullanılıyor": bir kullanıcının iki `sepas` entegrasyonu var, ilk kayıt seçiliyor.
- 3 vakada "vhs_kayseri provider'ına karşılık entegrasyon yok".
- 2 vakada "tesiste provider yok".
- Hepsinde V3 sessizce Metot 1'e düşüyor ya da ilk kaydı alıyor; kasa bunu olduğu gibi kaydetti.
