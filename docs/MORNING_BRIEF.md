# Subah ka Current Affairs Brief (Feature 1)

Roz subah ek baar (default 06:30) app khud ye karta hai, app band ho tab bhi:

1. The Hindu (national, editorial, international, economy, science, environment) aur PIB ki RSS feed padhta hai. Sansad TV (Rajya Sabha TV) ke liye web search `site:sansadtv.nic.in` chalta hai.
2. Pichhle 30 ghante ki, pehle na bheji gayi khabrein chhantta hai (purane links yaad rakhta hai).
3. Ek model-call se khabrein GS1 se GS4 me baantta hai: kya hua, syllabus ki asli line, Prelims tatha, Mains angle, aur aakhir me abhyas prashn. Tathya sirf feed se, apni yaad se nahi.
4. Drive ke "Prathama Notes" folder me note banata hai (naam: `2026-12-14 करेंट अफेयर्स ब्रीफ सामान्य अध्ययन एक से चार`) aur Telegram ke Saved Messages me bhejta hai (lambi ho to hisson me).

## Kaise chalu karein
Schedules screen -> "सुबह का करेंट अफेयर्स ब्रीफ" card: time likho (24 ghante, jaise 06:30), ✓ dabao. ▶ se abhi ek brief bana kar test kar sakte ho. ✕ se band.

## Zaroori
- Settings me Drive aur Telegram connected aur on hone chahiye. Jo nahi hoga, wo hissa chhoot jayega aur notification me likha aayega.
- Exact alarm permission ho to time par chalta hai, warna kuch minute late.
- Model na chale to sirf sourcewise surkhiyan bheji jati hain.
- Feed ke pate `src/lib/briefCore.ts` (`BRIEF_FEEDS`) me hain; koi feed band ho to wahi ek skip hoti hai, baaki chalti hain. Sansad TV ki pakki khabar-feed nahi mili, isliye wahan search use hota hai.

## Code
- `src/lib/briefCore.ts` pure logic (RSS parse, filter, prompt, Telegram split)
- `src/lib/morningBrief.ts` pura pipeline + schedule on/off
- `src/lib/scheduleTask.ts` `kind: 'brief'` wale job ko is pipeline par bhejta hai
- Tests: `__tests__/Brief.test.ts`
