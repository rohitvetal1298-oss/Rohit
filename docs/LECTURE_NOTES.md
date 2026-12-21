# Video aur PDF se notes (Feature 4)

## YouTube lecture
Settings -> "Document summary" ke neeche **YouTube lecture notes**: link daalo, Detail aur Language (upar ke chips se) chuno, "Lecture notes banao" dabao. Ya chat me link do aur bolo "iske notes banao" (tool: `youtube_lecture_notes`).

Gemini video ko khud **dekhta aur sunta** hai (video download nahi hota), isliye notes sirf transcript nahi hote. Unme hota hai:
- एक नज़र में (5-7 pankti)
- मुख्य बिंदु, lecture ke kram me, har bindu par [mm:ss] samay
- स्क्रीन और बोर्ड पर दिखी सामग्री (slide, table, nakshe, diagram)
- प्रीलिम्स ke liye tathya, मेन्स ke liye bindu
- सिलेबस से संबंध (asli sylabus ki pankti)
- महत्वपूर्ण शब्द
- दोहराने के प्रश्न (flashcard: "प्रश्न: ... | उत्तर: ...")
- अस्पष्ट ya chhuta hua (jo textbook se milana chahiye)

Tathya sirf video se; jo saaf na sune/dikhe use "[unclear at mm:ss]" likha jata hai. Maximum lagbhag 2 ghante ka lecture (low media resolution se). Ek ghante ke lecture me 1 se 4 minute lagte hain, tab tak ऐप khula rakho.

Taiyar notes par **Drive** aur **Telegram** button: Drive ke "Prathama Notes" me note ya Telegram ke Saved Messages me (lamba ho to hisso me). Chat tool se `save_to_drive` (default haan) aur `send_telegram` (default nahi).

## NCERT / koi bhi PDF
Pehle se maujood "Document summary" hi hai: file chuno, Style me **UPSC notes**, Detail aur Language chuno, Summarise. 1000+ page bhi chalta hai (hisso me baant kar, kai API key par). Taiyar summary kholne par ab wahi **Drive** aur **Telegram** button milte hain.

## Zaroori
- Gemini provider aur kam se kam ek API key chahiye (sirf OpenAI-jaisa provider chalega nahi, video Gemini ka native API padhta hai).
- Video public ya unlisted ho; private, umr-seema wale ya live chalu stream nahi khulte. Ye saaf Hindi sandesh me bataya jata hai.
- Gemini ki muft seema me roz YouTube dekhne ke ghante tay hain; seema bhar jaye to agli key aazmayi jati hai, sab bhar jayein to batata hai.

## Code
`src/lib/lectureCore.ts` (shuddh logic), `lectureNotes.ts` (Gemini + Drive/Telegram), `docsum/docSumTools.ts` (chat tool), `docsum/geminiNative.ts` (video link aur resolution), `components/DocSummarySection.tsx` (screen). Tests: `__tests__/Lecture.test.ts`.
