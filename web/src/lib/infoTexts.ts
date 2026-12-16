/** Explanations behind the (i) buttons: one plain sentence on what it is, then 1–3 short lines on how it is worked out. */
export type InfoKey =
  | "advice" | "limit" | "nextStop" | "punct" | "energy" | "section"
  | "kpiUsed" | "kpiRef" | "kpiSaving" | "kpiFinal" | "breakdown" | "energyChart" | "speedChart" | "byStation" | "deviations" | "realTrip";
export interface Info { title: string; what: string; how: string[] }

export const INFO_UZ: Record<InfoKey, Info> = {
  advice: {
    title: "Tavsiya etilgan tezlik",
    what: "RL model shu joy uchun bergan tezlik — o'zgartirilmagan holda. Uni hozirgi tezlik bilan solishtiring.",
    how: [
      "Har 50 m uchun modelning chiqishi (result_50m.csv, suggested_kmh).",
      "Motorsiz oraliqda bu raqam maqsad emas: poyezd undan tezroq yursa ham bo'ladi.",
      "Model faqat bekatlar orasida ishlaydi. Bekatga kirish, to'xtash va turishni tizim boshqaradi.",
    ],
  },
  limit: {
    title: "Ruxsat etilgan tezlik",
    what: "Shu joyda yurish mumkin bo'lgan eng yuqori tezlik.",
    how: ["RL ma'lumotlaridagi cheklov (speed_plan_50m): 40, 60, 70 yoki 80 km/soat."],
  },
  nextStop: {
    title: "Keyingi bekat",
    what: "Keyingi to'xtash bekati va unga qancha yo'l hamda vaqt qolgani.",
    how: ["Jo'nash vaqti — jadval bo'yicha.", "Jo'nashgacha — shu vaqtgacha qolgan vaqt."],
  },
  punct: {
    title: "Jadval holati",
    what: "Jadvalga ulgurib boryapsizmi, shuni ko'rsatadi.",
    how: ["Yashil — o'z vaqtida (±15 soniya).", "Qizil — kechikyapsiz.", "Ko'k — erta, keraksiz shoshilyapsiz."],
  },
  energy: {
    title: "Energiya sarfi",
    what: "Safar boshidan qancha tok sarflandi va tavsiyaga amal qilsangiz qancha bo'lardi.",
    how: [
      "Ortiqcha = Sarflandi − Tavsiya bilan.",
      "Faqat motor sarfi solishtiriladi: isitish, yoritish va bekatda turish ortiqcha hisoblanmaydi.",
    ],
  },
  section: {
    title: "Oraliq hisoboti",
    what: "Oldingi bekatdan shu bekatgacha bo'lgan oraliq natijasi.",
    how: ["Ortiqcha = shu oraliqda sarflangan − tavsiya bilan bo'lardi.", "Faqat motor sarfi solishtiriladi."],
  },
  kpiUsed: {
    title: "Sarflandi",
    what: "Butun safarda sarflangan tok.",
    how: ["kVt·soat/km — har kilometrga o'rtacha sarf.", "RL modelida — haqiqiy qatnov: poyezdda yozilgan tezliklar NeTrainSim da hisoblangan."],
  },
  kpiRef: {
    title: "Tavsiya bo'yicha",
    what: "Tavsiyaga to'liq amal qilinganda qancha tok sarflanardi.",
    how: ["Xuddi shu reys tavsiya bo'yicha yuradigan haydovchi bilan hisoblanadi.", "RL modelida — modelning o'z yurishi (NeTrainSim), fayldagi energiya aynan shunday."],
  },
  kpiSaving: {
    title: "Tejash imkoniyati",
    what: "Tavsiyaga amal qilinganda qancha tejash mumkin edi.",
    how: ["Sarflandi − Tavsiya bo'yicha.", "Foiz — shu farqning jami sarfga nisbati."],
  },
  kpiFinal: {
    title: "Yakuniy bekat",
    what: "Oxirgi bekatga jadvalga nisbatan qachon yetib kelindi.",
    how: ["±30 soniya ichida — o'z vaqtida."],
  },
  breakdown: {
    title: "Energiya tarkibi",
    what: "Tok nimaga sarflangani.",
    how: [
      "Motorlar — poyezdni yurgizish.",
      "Yordamchi tizimlar — isitish, yoritish, kompressor (poyezd turganda ham ishlaydi).",
      "Rekuperatsiya — tormozlashda tarmoqqa qaytarilgan tok (faqat zamonaviy poyezdda).",
    ],
  },
  energyChart: {
    title: "Energiya grafigi",
    what: "Safar davomida sarf qanday yig'ilgani.",
    how: ["Qora — haqiqiy, yashil — tavsiya bilan.", "Orasidagi qizil maydon — ortiqcha sarf."],
  },
  speedChart: {
    title: "Tezlik grafigi",
    what: "Bitta oraliqdagi tezlik.",
    how: ["Qora — haqiqiy, sariq — tavsiya, qizil zona — ruxsat etilmagan.", "Qora chiziq sariqqa qancha yaqin bo'lsa, shuncha tejamkor."],
  },
  byStation: {
    title: "Bekatlar bo'yicha",
    what: "Har bir oraliqdagi sarf: haqiqiy va tavsiya bilan.",
    how: ["Qizil raqam — ortiqcha sarf, ✓ — tejamkor."],
  },
  realTrip: {
    title: "Model va haqiqiy qatnov",
    what: "Model bilan haqiqiy poyezd qatnovining NeTrainSim dagi energiyasi.",
    how: [
      "Haqiqiy qatnov — poyezdda yozib olingan tezliklar NeTrainSim ga berilgan va energiya shu yerda hisoblangan.",
      "Model — RL modelning o'z yurishi, xuddi shu simulyatorda.",
      "Ikkalasida ham faqat motor energiyasi bor. Bekatga jo'nash vaqtigacha yetib kelsa — o'z vaqtida, erta kelsa kutadi.",
      "Haqiqiy qatnovning yo'li 75,0 km: bekatlari biznikiga moslab joylashtirilgan.",
      "Model, vaqtida — modelning tezligi har bir oraliqda jadval bergan vaqtga moslangan: erta keladigan joyda sekinroq, kechikadigan joyda tezroq.",
    ],
  },
  deviations: {
    title: "Tavsiyadan og'ilgan joylar",
    what: "Tavsiyadan sezilarli tez yoki sekin yurilgan joylar.",
    how: ["Kamida 300 m davomida 5 km/soatdan ko'p farq.", "Yonidagi raqam — shu joyda ortiqcha sarflangan tok."],
  },
};

export const INFO_EN: Record<InfoKey, Info> = {
  advice: {
    title: "Advised speed",
    what: "The speed the RL model gives for this spot, unchanged. Compare it with your current speed.",
    how: [
      "The model's output for every 50 m (result_50m.csv, suggested_kmh).",
      "In a coasting section the number is not a target: rolling faster with motors off is fine.",
      "The model works only between stops. The approach, the stop and the dwell are controlled by the system.",
    ],
  },
  limit: {
    title: "Speed limit",
    what: "The highest speed allowed at this spot.",
    how: ["The limit from the RL dataset (speed_plan_50m): 40, 60, 70 or 80 km/h."],
  },
  nextStop: {
    title: "Next stop",
    what: "The next station where the train stops, and how much distance and time are left.",
    how: ["Departure — from the timetable.", "Time to departure — how long until then."],
  },
  punct: {
    title: "Timetable status",
    what: "Shows whether you are keeping the timetable.",
    how: ["Green — on time (±15 seconds).", "Red — running late.", "Blue — early, hurrying for nothing."],
  },
  energy: {
    title: "Energy used",
    what: "How much power has been used since departure, and how much it would be following the advice.",
    how: ["Excess = Used − With advice.", "Only motor energy is compared: heating, lighting and standing at stations never count as excess."],
  },
  section: {
    title: "Section report",
    what: "The result for the section from the previous station to this one.",
    how: ["Excess = used on this section − what it would be with the advice.", "Only motor energy is compared."],
  },
  kpiUsed: { title: "Used", what: "Power used over the whole trip.", how: ["kWh/km — the average per kilometre.", "With the RL model — the real trip: the speeds recorded on the train, computed in NeTrainSim."] },
  kpiRef: {
    title: "With the advice",
    what: "How much power the trip would use if the advice were followed fully.",
    how: ["The same service is simulated with a driver who follows the advice.", "With the RL model — the model's own run (NeTrainSim), its energy exactly as in the file."],
  },
  kpiSaving: {
    title: "Saving potential",
    what: "How much could have been saved by following the advice.",
    how: ["Used − With the advice.", "The percent is that difference out of the total used."],
  },
  kpiFinal: { title: "Final station", what: "When the train reached the last station against the timetable.", how: ["Within ±30 seconds is on time."] },
  breakdown: {
    title: "Energy breakdown",
    what: "What the power was used for.",
    how: [
      "Motors — moving the train.",
      "Auxiliary systems — heating, lighting, compressor (they run even while standing).",
      "Regeneration — power returned to the line when braking (modern train only).",
    ],
  },
  energyChart: {
    title: "Energy chart",
    what: "How the energy adds up along the trip.",
    how: ["Black — actual, green — with the advice.", "The red area between them is the excess."],
  },
  speedChart: {
    title: "Speed chart",
    what: "The speed on one section.",
    how: ["Black — actual, amber — advice, red zone — not allowed.", "The closer black stays to amber, the more efficient."],
  },
  byStation: { title: "By station", what: "Energy on each section: actual and with the advice.", how: ["A red number is excess, ✓ means efficient."] },
  realTrip: {
    title: "Model vs the real trip",
    what: "The energy of the model and of the real train's trip, both in NeTrainSim.",
    how: [
      "Real trip — the speeds recorded on the train, run through NeTrainSim, which computes the energy.",
      "Model — the RL model's own run in the same simulator.",
      "Both hold motor energy only. A stop is on time if the train gets there by its departure time; early, it waits.",
      "The real trip's track is 75.0 km; its stations are aligned with ours.",
      "Model, on time — the model's speed fitted on each section to the timetable's time: slower where it would be early, faster where it would be late.",
    ],
  },
  deviations: {
    title: "Where the driver deviated",
    what: "Places where the driver went noticeably faster or slower than advised.",
    how: ["More than 5 km/h off for at least 300 m.", "The number beside it is the extra power used there."],
  },
};
