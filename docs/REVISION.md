# Spaced revision (1, 7, 30 din) aur "गलती की कॉपी" (Feature 2)

## Kya karta hai
1. **Vishay dohrav me:** chat me bolo "isse dohrav me daalo". Model jo padhaya use se 1 se 3 flashcard banata hai. 1, 7 aur 30 din baad us din ki entry **Google Tasks** me aati hai (Tasks jura na ho to **Calendar** me subah 7:30 se 15 minute). Entry me pehle sawal hota hai, jawab neeche alag, taaki pehle khud soch sako.
   Pehla card din-1 (seedha sawal), dusra din-7 (dusre kon se), teesra din-30 (Mains shaili).
2. **Galat MCQ:** bolo "ye galat hua, sahej lo". Sawal aur vikalp jyon ke tyon, sahi uttar aur karan **गलती की कॉपी** me jama hote hain (Drive ke "Prathama Notes" me ek hi note, har baar naye sire se likhi jati hai), aur wahi sawal 1, 7, 30 din baad Tasks/Calendar me phir aata hai. Wahi sawal dobara galat ho to ginti badhti hai ("2 baar galat") aur chakra aaj se phir shuru.
3. **Roz subah 7 baje (chalu karo to):** ऐप jo entry bana nahi paya (net band tha, Tasks abhi jura nahi tha) unhe banata hai aur notification me "आज दोहराने हैं N" batata hai.
4. **Saptahik report me 5va hissa:** is hafte kitne vishay jude, kitne galat prashn aaye, copy me kul kitne.

## Chalu kaise karein
- Settings me Tasks (ya Calendar) aur Drive jude aur on hone chahiye.
- Schedules screen -> "दोहराव और गलती की कॉपी": ✓ se roz 7 baje ka job, ▶ abhi jaancho, 📓 copy abhi Drive me update.
- Chat tools (UPSC persona inhe khud bulata hai): `save_revision_topic`, `save_mistake`, `list_mistakes`, `revision_due`.

## Dhyan dene layak
- Sach ka srot ऐप ke andar ka record hai; Drive ki copy uska nakal hai. Drive me copy ko haath se badloge to agli baar overwrite ho jayegi.
- Tasks/Calendar me beete hue din ki entry nahi banti. Tasks Google ki taraf se sirf tareekh rakhta hai, samay nahi.
- Tasks/Calendar jurne se pehle jo item sahaje, wo ऐप me rehte hain aur roz subah ka job unki entry baad me banata hai.
- Ek hi cheez dono (Tasks aur Calendar) me chahiye to `where: both` (chat me bolo "dono me daalo").

## Code
`src/lib/revisionCore.ts` (shuddh logic), `revisionStore.ts` (store, Tasks/Calendar, Drive, roz ka job), `revisionTools.ts` (chat tools), `driveNotes.ts` (`upsertDriveNote`). Tests: `__tests__/Revision.test.ts`, `RevisionPush.test.ts`.
