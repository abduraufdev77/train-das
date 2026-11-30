# Elektrichka DAS: Toshkent-Janubiy → Xo'jakent sintetik dataseti va simulyator

Bu loyiha elektropoyezd haydovchisiga energiya tejaydigan tezlikni tavsiya qiladigan tizim (DAS, Driver Advisory System) uchun real hayotga yaqin sintetik ma'lumotlarni yaratadi. Tizim har 5 soniyada (≈ har 50 m'da) tavsiya etilgan tezlikni yangilaydi. Har bir bekatda va safar oxirida "qancha sarflandi, tavsiyaga amal qilganda qancha sarflanardi" degan hisobotni chiqaradi.

## Tez ishga tushirish · Quick start

Kerak: **Node.js 18+** (https://nodejs.org). Python faqat ma'lumotni qayta yaratish uchun kerak, ilovani ochish uchun emas.

```bash
cd web
npm install
npm run dev
```

Brauzerda http://localhost:5174 ni oching. Xarita fon qatlami uchun internet kerak.

*English:* install Node.js 18 or newer, then run the three commands above and open http://localhost:5174. All data the app needs is already in `web/public/data/`. `npm run build` makes a static site in `web/dist/` that any web server can host.

Ma'lumotni qayta yaratish (ixtiyoriy) uchun Python 3.9+ kerak. Faqat standart kutubxona ishlatiladi, `pip install` shart emas. Barcha xom manbalar `data/raw/` da saqlangan, shuning uchun internet kerak emas.

---

Hamma narsa `generator/` dagi skriptlar bilan qayta yaratiladi. Faqat Python 3 standart kutubxonasi kerak.

```bash
python3 -I generator/build_route.py .   # marshrut: geometriya, bekatlar, qiyalik, tezlik cheklovlari
python3 -I generator/sim.py .           # jadval + DAS + haydovchi modellari + fizika -> safarlar (~3 daqiqa)
python3 -I generator/validate.py .      # fizik va mantiqiy tekshiruvlar
```

**Simulyator ilovasi** (`web/`, React + TypeScript + MapLibre). U mobil ilovadek ishlaydi va brauzerda ochiladi:

```bash
cd web && npm install && npm run dev
```

Ilova doim http://localhost:5174 manzilida ochiladi (port band bo'lsa, boshqa portga o'tmaydi). U `web/public/data/` dagi fayllarni o'qiydi. Ma'lumot o'zgarsa, ularni qayta eksport qiling: `python3 -I generator/export_web.py .`

* **Simulyator.** Navigator uslubidagi xarita (OpenFreeMap, 3D binolar). Kamera poyezd ortidan biroz yuqoridan qaraydi, poyezd ekran o'rtasida turadi va oldindagi yo'l tepada ko'rinadi. Poyezd belgisi doim yo'l chizig'i yo'nalishida turadi: bosib o'tilgan yo'l kulrang, qolgani yashil. Har bir bekat ustida kichik kartochka bor: shu bekatdan jo'nash vaqti va bekatgacha masofa (o'tilgan bekatlarda haqiqiy jo'nash vaqti, ekspress to'xtamaydigan bekatlarda "to'xtamaydi"). Xaritani surish yoki zoom qilish mumkin; 3 soniya hech narsa qilinmasa kamera o'zi poyezdga qaytadi ("Poyezdga qaytish" tugmasi ham bor).
  * Tepada katta sariq raqam bilan **tavsiya etilgan tezlik** va ko'rsatma chiqadi ("Tezlikni oshiring", "Shu tezlikda yuring", "Motorlarni o'chiring", "Sekinlang" — har birining qisqa izohi bilan), yonida haydovchi tavsiyadan qancha tez yoki sekin ekani.
  * Pastda kichik spidometr, cheklov belgisi, keyingi bekat (masofa, jo'nash vaqti, kechikish) va doim ko'rinib turadigan uchta ko'rsatkich: shu paytgacha sarflangan energiya, tavsiyaga amal qilinganda qancha bo'lardi va safar boshidan o'tgan vaqt. "Batafsil" tugmasi joriy oraliq tezlik grafigini (haqiqiy, tavsiya, ruxsat etilmagan zona) va energiya grafigini (haqiqiy va tavsiya bo'yicha sarf, oradagi ortiqcha) ochadi.
  * Har bir bekatda shu oraliq bo'yicha energiya hisoboti chiqadi.
* **Hisobot.** Safar bo'yicha energiya va tejamkorlik: jami sarf, tavsiya bo'yicha sarf, tejash imkoniyati; bekatma-bekat solishtirish; tezlik profili; tavsiyadan og'ilgan joylar.
* **Sozlamalar (administrator).** Har bir reysning bekatlardan jo'nash vaqtini tahrirlash, reys qo'shish va o'chirish, bekatlarda to'xtash vaqtini o'zgartirish, JSON eksport/import. Fizik jihatdan ulgurib bo'lmaydigan vaqtlar qizil bilan belgilanadi.
* **Ikki til.** O'zbekcha va inglizcha; til Sozlamalar sahifasining tepasida almashtiriladi va shu qurilmada eslab qolinadi. Matnlar `web/src/lib/i18n.ts` da.
* **Simulyatsiya brauzerda hisoblanadi.** `web/src/engine/` dagi fizika, DAS va haydovchi modellari Python generatorining TypeScript nusxasi. Bitta safar 0,1–0,3 soniyada hisoblanadi, shuning uchun jadval o'zgarishi darhol natijaga ta'sir qiladi. Ikki nusxani bir-biriga mos holda saqlash kerak.

---

## 1. Manbalar va ulardan nima olindi

| Manba | Nima olindi | Izoh |
|---|---|---|
| `Toqimachi_Xojikent_Elektropoyezd_Malumotlari.docx` | Bekatlar ro'yxati, turi, to'xtash vaqtlari, tezlik qoidalari (peregon, strelka, pereyezd, ko'prik, platforma), tezlanish/tormoz/inersiya ko'rsatkichlari, quvvat, yordamchi iste'mol, arxitektura (fizik model + LLM) | Barcha ko'rsatkichlar `validate.py` da tekshiriladi |
| Szkopiński & Kochan, *Energies* 2023, 16, 1764 (PDF) | Harakatga qarshilik formulasi F = A + B·V + C·V², energiyani 1 soniyalik qadamlar bilan hisoblash (Z = ΣF·ΔS + ΔE_kin), aylanuvchi massa, xizmat tormozi 0.5 m/s², tezlikni oldindan moslash (variant 5) | Maqola ETR610 uchun; koeffitsiyentlar ER9E ga moslangan |
| tashtrans.uz jadvali (11.2026, rasm) | 4+4 oddiy reys va 2+2 ekspress reysning har bir bekatdan jo'nash vaqti | Qo'lda matnga o'tkazildi: `data/raw/timetable_tashtrans_2026-11.csv`, `timetable_tashtrans_express_2026-11.csv` (rasmlar ham `data/raw/` da) |
| RL ma'lumotlari (`speed_plan_50m` / `result_50m`, ERL) | Bekatlar orasidagi masofa va tezlik cheklovlari | Haqiqiy qiymatlar deb qabul qilingan (foydalanuvchi tasdig'i, 30.11.2026) |
| OpenStreetMap (Overpass, ODbL), openrailwaymap.app bilan bir xil ma'lumot | Xarita uchun yo'l geometriyasi, 24 ta bekat koordinatasi, pereyezdlar, ko'priklar, strelkalar, egrilik radiuslari | `data/raw/osm_railway_corridor.json` |
| SRTM 30 m (OpenTopoData) | Balandlik va qiyalik profili | `data/raw/elevation_srtm30m.json` |

### Manbalar orasidagi farqlar (muhim)

* **Masofa.** Bekatlar orasidagi masofa RL ma'lumotlaridan olinadi: Toshkent-Janubiy → Xo'jakent **74,889 km** (50 m aniqlikda). OSM geometriyasi bo'yicha bu 75,26 km. Xaritadagi chiziq bekatlar orasida RL masofasiga moslab cho'zilgan, shuning uchun har bir bekat aynan RL km'ida turadi (`stations.csv` da OSM km'i ham `osm_km` ustunida saqlangan). km 0 — Toshkent-Janubiy.
* **Balandlik.** SRTM bo'yicha 418 m → 758 m (+340 m, o'rtacha +4,6‰). Docx'da 440 → 850 m deyilgan. Qiyalik 500 metrlik elementlarga silliqlangan, maksimal +13,5‰.
* **Tezlik cheklovlari RL ma'lumotlaridan.** 8 ta zona, 40/60/70/80 km/soat (2-bo'lim). Avvalgi qoidalar asosidagi sintetik cheklovlar (strelka, pereyezd, ko'prik, burilish, vaqtinchalik cheklovlar) olib tashlandi. Diqqat: bu cheklovlar bilan tashtrans jadvalining ayrim vaqtlari bajarib bo'lmaydi. Masalan, G'azalkent → Xo'jakent (13,5 km) butunlay 40 km/soat zonasida, ekspress esa uni 14 daqiqada o'tadi (o'rtacha 58 km/soat). Shuning uchun ekspress jadvalimiz tashtrans'dan 17–26 daqiqa kech chiqadi.
* **Jadvaldagi oraliq vaqtlar fizik jihatdan imkonsiz joylari bor.** Masalan, 07:46 reysida Qodiriya → Qibray (3,3 km) 2 daqiqada ko'rsatilgan. Jadvalning o'zida ham "oraliq bekatlarda vaqt 2 daqiqagacha farq qilishi mumkin" deyilgan. Shuning uchun quyidagicha qilindi:
  * Toshkent-Janubiy, Salor, Chirchiq va Xo'jakent vaqtlari saqlandi (fizik jihatdan bajarib bo'lsa);
  * ular oralig'idagi vaqt har bir oraliqning texnik minimal vaqtiga proporsional taqsimlandi (bir xil % zaxira bilan, jadval tuzuvchilar shunday qiladi).

  Natija `data/schedule.csv` da. Har bir bekat uchun tashtrans vaqtidan farqi (`delta_vs_tashtrans_min`) ham ko'rsatilgan.
* **Energiya.** Docx'da "72 km uchun 450–750 kVt·soat" deyilgan. Fizik model bo'yicha (ER9E, 6 vagon, ~300 t) yuqoriga (Xo'jakent tomon) DAS bilan **≈ 860–1020 kVt·soat**, pastga **≈ 420–540 kVt·soat** chiqadi. Ikki yo'nalishning o'rtachasi docx oralig'iga tushadi. Yuqoriga ko'proq ketishining sababi: faqat 340 m ko'tarilishning o'ziga ≈ 345 kVt·soat sarflanadi. Haqiqiy hisoblagich ma'lumoti bilan kalibrlash kerak.
* **Botanika** 2026-yil noyabr jadvalida yo'q, shuning uchun olib tashlandi. RL ma'lumotlarida ham 24 ta bekat bor va ular tartib bo'yicha aynan mos keladi.
* **Ekspress** endi haqiqiy jadvaldan: Toshkent → Chinorkent (08:47, 12:15) va Chinorkent → Toshkent (Xo'jakentdan 11:00, 14:31). Bizning marshrut Xo'jakentda tugaydi, Chinorkent qismi olinmagan. Ekspress To'qimachida to'xtamaydi.

---

## 2. Marshrut modeli (`data/route/`)

| Fayl | Mazmuni |
|---|---|
| `stations.csv` | 24 ta bekat. Ustunlar: koordinata, km (Toshkent-Janubiydan), oldingi bekatgacha masofa, balandlik, to'xtash vaqti, ekspress to'xtaydimi |
| `route_profile_50m.csv` | **Har 50 m uchun:** km, lat/lon, balandlik, qiyalik ‰, egrilik radiusi, liniya tezligi, statik cheklov va sababi, ikki yo'nalish uchun samarali cheklov (poyezd dumi cheklovdan chiqquncha), keyingi bekat va unga masofa |
| `speed_limits_static.csv` | Bo'lakli-doimiy cheklovlar (8 segment, RL ma'lumotlaridan) |
| `speed_restriction_zones.csv` | Cheklov zonalari va manbasi (`rl_dataset`) |
| `infrastructure.csv` | Pereyezdlar (shlagbaum turi), ko'priklar (uzunligi), strelkalar, km bilan (faqat ma'lumot uchun, cheklovga ta'sir qilmaydi) |
| `route.json` | Simulyator va xarita uchun 10 metrlik massivlar (lat, lon, km, balandlik, qiyalik, radius, cheklov) |
| `route.geojson` | Xarita uchun: marshrut chizig'i, bekatlar, tezlik segmentlari (rang berish uchun), pereyezdlar |

**Tezlik cheklovlari** (RL ma'lumotlari, `speed_plan_50m`; 50 m'lik qator d dan d + 50 m gacha amal qiladi):

| km | Cheklov |
|---|---|
| 0,00–3,05 | 40 km/soat |
| 3,05–6,95 | 70 km/soat |
| 6,95–10,65 | 40 km/soat |
| 10,65–20,45 | 60 km/soat |
| 20,45–33,25 | 80 km/soat |
| 33,25–39,15 | 60 km/soat |
| 39,15–50,45 | 80 km/soat |
| 50,45–74,89 | 40 km/soat |

Cheklov poyezdning boshi zonaga kirgandan boshlab dumi zonadan chiqquncha amal qiladi (`effective_limit_*`).

---

## 3. Fizik model (`generator/physics.py`, `data/rolling_stock.json`)

Bir massali nuqta modeli, 1 soniyalik qadam (4 ta ichki qadam):

```
m_eff · dv/dt = F_tortish − F_tormoz − R(v) − G
F_tortish ≤ min(F_max, P_max / v)                    doimiy kuch, keyin doimiy quvvat
R(v) = (a + b·V + c·V² + 700/R_egri) · m·g/1000      Davis (V km/soat, N/kN birlikda)
G    = i[‰] · m·g/1000                               qiyalik (ko'tarilishda +)
E_kontakt_tarmoq = Σ F_tortish·Δs / η + P_yordamchi·Δt − E_rekuperatsiya
```

| Parametr | ER9E (6 vagon) | EMU_REGEN (taxminiy, Škoda 25Ev / EP3D sinfi) |
|---|---|---|
| Massa (bo'sh) | 283 t, aylanuvchi massa ×1,08 | 255 t, ×1,07 |
| F_max / P_max | 215 kN / 2400 kW | 210 kN / 2800 kW |
| Qarshilik a, b, c | 1,1 / 0,011 / 0,00018 | 0,95 / 0,0086 / 0,00015 |
| η (tarmoqdan g'ildirakkacha) | 0,83 | 0,86 |
| Yordamchi quvvat | 90–150 kW (faslga qarab) | 90–170 kW |
| Tormoz (rejalash / maksimal) | 0,5 / 0,7 m/s² | 0,5 / 0,8 m/s² |
| Rekuperatsiya | yo'q | bor, 65 % samaradorlik |

Docx bilan solishtirish (`validate.py` tekshiradi): 0→80 km/soat **45 s / 573 m** (docx 45–55 s, 550–700 m); 80→0 xizmat tormozi **473 m** (docx 450–600 m); inersiyada 1 km'da **−4,6 km/soat** (docx 3–6).

---

## 4. DAS algoritmi (`generator/das.py`)

Har bir bekatlararo oraliq uchun optimal boshqaruv tuzilmasi ishlatiladi (Pontryagin / Howlett, CATO kabi C-DAS tizimlarida ham shunday): **TEZLANISH → TEZLIKNI USHLASH (vc) → INERSIYA → TORMOZ**.

1. Orqaga qarab "tormoz konverti" hisoblanadi: har bir nuqtadan keyingi barcha cheklovlarga (−3 km/soat zaxira bilan) va bekatda to'xtashga 0,5 m/s² bilan ulgurish mumkin bo'lgan eng katta tezlik.
2. Har bir sayohat tezligi vc (1 km/soat qadam bilan) uchun inersiyaga o'tish nuqtasi ikkiga bo'lish (bisection) usuli bilan topiladi. Shart: yetib kelish vaqti jadvalga teng bo'lishi.
3. Kontakt tarmoqdan eng kam energiya oladigan (vc, inersiya nuqtasi) juftligi tanlanadi.
4. **Onlayn rejim** har 5 s ishlaydi. Agar poyezd rejadan 20 s'dan ko'proq kechiksa yoki oldinga ketsa, yoki tezlik farqi 8 km/soat'dan oshsa, joriy holatdan qayta rejalashtiriladi (`das_replans`). Haydovchiga ko'rsatiladigan tezlik "≈2 s oldindagi" reja tezligi bo'ladi, lekin hech qachon cheklov − 2 km/soat'dan oshmaydi. Bekatga yaqinlashgan sari u tormoz egri chizig'i bo'yicha kamayib boradi.

Bitta oraliqni rejalash ≈ 0,1 s davom etadi, shuning uchun real vaqtda ishlatishga yaroqli.

## 5. Haydovchi modellari va safarlar (`generator/sim.py`)

| Profil | Xatti-harakati |
|---|---|
| `das_perfect` | Tavsiyaga aniq amal qiladi. **"Tavsiya bo'yicha yurganda" energiyasi shu safardan olinadi** |
| `das_follower` | Tavsiyaga 3 s kechikish bilan, ±4 km/soat shovqin bilan amal qiladi. Inersiya tavsiyasining 80 % ini bajaradi. 1–3 ta 1–3 km'lik qismda tavsiyani e'tiborsiz qoldiradi (tezroq yoki sekinroq yuradi) |
| `experienced` | DAS'siz. Jadvalni biladi: oraliqning o'rtacha kerakli tezligidan ~45 % yuqori tezlikda yuradi, bekatdan 900 m oldin inersiyaga o'tadi |
| `aggressive` | DAS'siz. Cheklov tezligida yuradi (ba'zan +1,5 km/soat oshirib), inersiyasiz, kech va ~0,6 m/s² bilan tormozlaydi. Eng yomon holat |

Generatsiya qilingan safarlar:

* 8 ta jadval reysi (4 ta yuqoriga, 4 ta pastga) × 4 profil = **32 ta ER9E safari**;
* **8 ta ekspress** (2+2 haqiqiy ekspress reysi × 2 profil, EMU_REGEN, 5 ta oraliq to'xtash);
* fasl (qish / yoz / kuz → yordamchi quvvat) va yo'lovchi soni (400–950, eng gavjum soatlarda ko'proq) har xil.

## 6. Safar ma'lumotlari (`data/`)

| Fayl | Mazmuni |
|---|---|
| `trips_index.csv` | Har bir safar: energiya, tavsiya bo'yicha energiya, tejash imkoniyati (kVt·soat va %), kechikish, maksimal tezlik, cheklovdan oshgan soniyalar |
| `trips/<id>/telemetry_5s.csv` | **Jonli oqim (har 5 s):** vaqt, km, lat/lon, tezlik, tezlanish, tavsiya etilgan tezlik va rejim (ACCELERATE/CRUISE/COAST/BRAKE), cheklov va sababi, haydovchi rejimi, tortish va tormoz kuchi, tarmoqdan olinayotgan quvvat (kW), jamlangan energiya (tortish, yordamchi, rekuperatsiya), keyingi bekatgacha masofa, rejaga nisbatan kechikish |
| `trips/<id>/profile_50m.csv` | **Har 50 m:** haqiqiy tezlik, ko'rsatilgan tavsiya, ideal DAS safari tezligi, farq, vaqt va energiya (haqiqiy va ideal) |
| `trips/<id>/stops.csv` | Har bir bekatdagi hisobot: oraliqda sarflangan energiya va tavsiya rejimidagi energiya, kechikish, o'zbekcha matn |
| `trips/<id>/summary.json` | Safar xulosasi, tavsiyadan og'ish qismlari (`deviation_sections`: km oralig'i, o'rtacha farq, qo'shimcha kVt·soat), `report_uz`. LLM'ga uzatish uchun tayyor JSON |
| `schedule.csv` | Har bir reysning bekatma-bekat sintetik jadvali, minimal vaqt, zaxira %, tashtrans'dan farqi |
| `ml_training_50m.csv` | Barcha safarlarning 50 m'lik qatorlari bitta jadvalda (XGBoost/MLP o'qitish uchun: holat + marshrut → `ref_speed_kmh` / `suggested_kmh`) |

Hisobot namunasi (`trips/up_1332_ER9E_das_follower/summary.json`):

> Elektrichka safar davomida 1097.2 kVt·soat energiya sarfladi. Iskandar - Barraj oralig'ida (km 57.0–57.4) tizim taklif qilgan tezlikdan o'rtacha 12 km/soat sekinroq yurdi (+4.2 kVt·soat; orqada qolgani uchun keyin kuchliroq tezlanishga to'g'ri keldi). ... Agar taklif qilingan tezlikda yurganda 999.2 kVt·soat sarflagan bo'lar edi (tejash imkoniyati 98.0 kVt·soat, 8.9%). Yakuniy bekatga kechikish 219 s yetib keldi.

### Natijalar qisqacha (ER9E, 74,89 km, ichki rejalashtiruvchi)

| Yo'nalish | Profil | Energiya, kVt·soat | Tavsiyaga nisbatan ortiqcha |
|---|---|---|---|
| Yuqoriga (Xo'jakent) | das_perfect | 856–1023 | 0 % (etalon) |
| | das_follower | 1018–1097 | 7–15 % |
| | experienced | 963–1123 | 9–11 % |
| | aggressive | 1123–1369 | 24–26 % |
| Pastga (Toshkent-Janubiy) | das_perfect | 424–536 | 0 % |
| | das_follower | 455–708 | 7–23 % |
| | experienced | 512–644 | 13–19 % |
| | aggressive | 693–748 | 28–40 % |

Cheklovlar past bo'lgani uchun (eng ko'pi 80 km/soat, oxirgi 24 km 40 km/soat) `aggressive` va `experienced` profillarning ortiqcha sarfi avvalgi versiyadagidan kamaydi.

* **Ortiqcha sarf faqat motorlar bo'yicha hisoblanadi.** Yordamchi tizimlar (isitish/konditsioner, yoritish, kompressor; 90–170 kVt) poyezd turganda ham ishlaydi va haydash uslubiga bog'liq emas. Shuning uchun "tavsiya bo'yicha" energiya = tavsiya rejimidagi motor energiyasi + shu safarning o'z yordamchi sarfi. Bekatda turish yoki erta yetib kelib kutish hech qachon "ortiqcha" deb hisoblanmaydi.
* `aggressive` profil eng yomon chegarani ko'rsatadi. Real haydovchilar odatda `experienced` va `das_follower` oralig'ida bo'ladi. Adabiyotda DAS bilan odatda 10–30 % tejash qayd etiladi.
* "Tejash imkoniyati" biroz manfiy bo'lishi mumkin. Sababi: etalon matematik optimum emas, balki rejaga amal qilgan simulyatsiya qilingan haydovchi.

## 7. Cheklovlar va keyingi qadam

* Tezlik cheklovlari RL ma'lumotlaridan olingan. ERL README sida ular "haydovchining o'lchangan tezligi bo'lishi mumkin" deyilgan, bu hali tasdiqlanmagan. ER9E qarshilik koeffitsiyentlari va yordamchi quvvat — baholangan qiymatlar. Haqiqiy tezlik varaqasi, poyezd tezlik yozuvlari (KLUB/registrator) va hisoblagich ma'lumoti bilan kalibrlash kerak (`rolling_stock.json` dagi `resistance_w0`, `traction_efficiency`, `aux_power_kW`).
* Modelda shamol, kontakt tarmoq kuchlanishining tushishi, signallar va oldindagi poyezd yo'q. Maqoladagi moving-block variant 5 keyinchalik qo'shilishi mumkin.
* EMU_REGEN parametrlari taxminiy, rasmiy texnik pasport kelganda almashtirilishi kerak.
* Ilova sozlamalari hozircha faqat shu qurilmada (brauzer xotirasida) saqlanadi. Bir nechta administrator uchun server (API va ma'lumotlar bazasi) kerak bo'ladi.

## 8. RL model tavsiyasi (v2) · RL advice

Simulyatordagi tavsiya etilgan tezlik endi [ERL](https://github.com/newuu-se/ERL) RL modeli rejasidan olinadi. Eski ichki rejalashtiruvchi safar sozlamalarida ("Advice source") qoladi. Oldingi versiyalar: `backups/elektrichka-v1-before-rl-2026-11-30.zip`, `backups/elektrichka-v2-rl-before-real-route-2026-11-30.zip`.

```
python3 -I generator/import_rl.py .
```

* Kirish: `data/rl/original/result_50m.csv` — modelning chiqishi (o'qitishda ishlatilmaydi). Tavsiya shu fayldagi `suggested_kmh` dan olinadi. `speed_plan_50m.xlsx` dan faqat drive/coast belgisi va RL poyezd tezligi olinadi. Fayllar o'zgartirilmaydi.
* Chiqish: `data/rl/rl_plan_50m.csv`, `web/public/data/rl_plan.json` va `data/rl/health_report.md` (tekshiruv natijasi).
* v3 dan boshlab bizning marshrut RL masofalari va cheklovlarida qurilgan, shuning uchun RL qatorlari to'g'ridan-to'g'ri o'z joyiga tushadi (ko'chirish yo'q, 24 ta bekat aynan mos).
* Ekrandagi tavsiya bekatlar orasida — modelning shu 50 m qatordagi qiymati, hech qanday tekislash yoki cheklovsiz.
* **Bekatda to'xtashni tizim boshqaradi, model emas** (bekatlar va turish vaqtlari o'zgarib turadi). Poyezd keyingi bekat uchun tormozlashni boshlashi kerak bo'lganda (tormoz yo'li 0,5 m/s² da + 5 s + 50 m), tavsiya tizimning tormoz egri chizig'iga o'tadi va poyezd to'xtaguncha shunday qoladi. Turish va jo'nash vaqtini ham tizim belgilaydi. Jo'nagandan keyin yana model ishlaydi. Ekranda: "Station approach · system", "Dwell · system".
* "Tavsiya bo'yicha" energiya — modelning harakatini takrorlagan haydovchi: model motor bilan yurgan joyda uning tezligiga, motorsiz joyda motorni o'chiradi. RL faylidagi kVt·soat boshqa simulyatordan (NeTrainSim) olingan, shuning uchun to'g'ridan-to'g'ri solishtirilmaydi.
* Ekranda buyruq matnlari ("tezlikni oshiring" va hokazo) yo'q: faqat tavsiya etilgan tezlik, hozirgi tezlik va ular orasidagi farq ko'rsatiladi. Standart til — ingliz tili.

Ma'lumot litsenziyasi: geometriya © OpenStreetMap hissadorlari (ODbL). Balandlik — NASA SRTM.
