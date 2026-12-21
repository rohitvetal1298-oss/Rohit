# Padhai tracker, screen time aur saptahik report (Feature 5)

## Kya karta hai
- **Shaam 6 baje (roz):** phone khud, app band ho tab bhi, aaj ab tak ka screen time padhta hai (sabse zyada chalne wale ऐप) aur notification me dikhata hai. Kal ka poora din pakka karke rakhta hai.
- **Ravivar subah 6 baje:** pichhle hafte (ravivar se shanivar) ki report Drive ke "Prathama Notes" me note ban kar upload hoti hai.
- **Report ke 4 hisse:** 1 padhai ke ghante (din-wise), 2 sylabus GS1 se GS4 kitna hua aur kaun se vishay baaki, 3 screen time ke top 5 ऐप (Instagram, YouTube ...), 4 subah ka ब्रीफ kitne din bana. Naye feature (revision, mock interview) jud jane par unke hisse yahin badhenge (`src/lib/reportCore.ts`).

## Chalu kaise karein
Schedules screen -> "पढ़ाई ट्रैकर और साप्ताहिक रिपोर्ट" card:
1. 🔑 dabao, phone ki "Usage access" list me ye ऐप चुनकर switch on karo (ye system ki khaas anumati hai, ऐप khud nahi le sakta).
2. ✓ dabao: dono jobs chalu. ✕ se band.
3. 📱 abhi screen time note, 📄 abhi report banakar test karo.

## Padhai ke ghante
TV par cast karke padhai phone ke screen time me nahi dikhti, isliye ghante aap batate ho:
- card me "आज कितने घंटे पढ़े" (jaise 2.5) aur +, ya
- chat me bolo: "aaj 3 ghante padha", "kal 90 minute GS2".
Vishay poora hone par chat me bolo: "GS2 ka sanghwad wala vishay poora hua". Sylabus ki asli panktiyon se milaya jata hai; ek se zyada milen to ऐप poochhta hai, chupchap andaza nahi lagata.

## Screen time ke bare me
- Sirf ऐप ka naam aur kitni der screen par raha, yeh padha jata hai. ऐप ke andar kya kiya, yeh nahi.
- Android purane events kuch hi din rakhta hai, isliye roz shaam ko kal ka din pakka kiya jata hai.
- Android hi ka module hai (`android/.../AmitUsageModule.kt`), iOS par nahi.

## Code
`src/lib/usageCore.ts`, `studyCore.ts`, `reportCore.ts` (shuddh logic, tests me), `screenTime.ts` (Android se), `studyStore.ts`, `studyTools.ts` (chat tools), `weeklyReport.ts`, `trackerSchedules.ts`, `scheduleTask.ts` (jobs ka raasta). Tests: `__tests__/Tracker.test.ts`.
