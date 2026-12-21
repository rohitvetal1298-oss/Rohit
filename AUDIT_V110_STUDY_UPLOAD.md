# v110 — Study Mode upload fixes

- Big files: `readFileBytes` now reads in 6 MB slices into one Uint8Array (old route built one base64 string
  of the whole file and failed ~200 MB). Study Mode limit is 400 MB (`MAX_STUDY_FILE_BYTES`); other features keep 150 MB.
- Subjects by UPSC paper (`src/lib/studySubjects.ts`): GS1 (History Ancient/Medieval/Modern/Post-Independence/World,
  Art & Culture, Geography x3, Society), GS2 (Polity x2, Governance x2, Social Justice, IR), GS3, GS4, Essay,
  Prelims CSAT, Current Affairs, Optional. PYQ also per paper. "History" filter still matches all History parts and old saves.
- Many files per subject: multi-select picker, unique ids, duplicate (name+size) skipped, partly-uploaded file resumes
  from the missing pieces when the same file is chosen again. 3 pieces processed in parallel (one key each).
- Tests: __tests__/StudySubjects.test.ts (pure logic, checked with node).
NOT verified: app build, real 200 MB PDF on a phone (pdf-lib must hold the whole file in memory; low-RAM phones may still fail).

## Overnight upload queue
- `src/lib/studyQueue.ts`: saved queue (many files, many subjects) -> "Shuru karo" -> files uploaded one by one in the
  foreground service (`AmitResearch.startLong`, 12 h limit, renewed every 5 h; notification "Study material upload chal raha hai").
- Rate limits: waits 15/45/90/180/300 s between tries per piece; a file is retried 3 times (2 min apart), always resuming from saved pieces.
- Files are picked with long-term access (no 200 MB cache copy). A notification is posted when the queue ends.
- Drawer: queue panel (counts, current file, start/stop, retry failed, clear done, battery-restriction button).
- Kotlin changed (ResearchService, AmitResearchModule): NOT compiled here. Whole queue NOT run on a device.
