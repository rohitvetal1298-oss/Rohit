# Google Keep — setup (2 min, after Gmail works)

1. Same Google Cloud project → **APIs & Services › Library › Google Keep API › Enable**.
2. Same Android Client ID as Gmail.
3. AmitAI › Settings › Google Keep → **Connect Keep** → same account → Allow.

Own sign-in, own token; Gmail, Calendar, Drive, Tasks and Keep never overwrite or revoke each other.
Scope: `keep` (read + write notes).

**Important:** Google offers the Keep API to **Google Workspace** accounts (work/school, or a custom domain).
A personal `@gmail.com` account can usually sign in, but Google then refuses the Keep calls and the app says so.
The Workspace admin may also have to allow the Keep API for the domain.

What the assistant can do: list/search notes, read a note, create a text note or a checklist, delete a note.
The Keep API has **no edit**, so an existing note cannot be changed (the assistant creates a new one instead).
Deleting always asks on screen first and cannot be undone.
