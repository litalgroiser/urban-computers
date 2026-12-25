# Urban Computers

Full working guide: `URBAN-BUILD.md` (local only). The assignment PDF in `personal/` is the source of truth.

- Speak simple Hebrew to the owner, feminine form. Code, file names and commits in English.
- Rules and prices live only in `rules/catalog.json`.
- Never read or print `.env`. Never commit `personal/` or `data/`.
- All services bind to 127.0.0.1. No real payments, no outgoing mail.
- Every database change is a migration in `supabase/migrations/`.
- Never say something works without a check that ran now.
- No `docker compose down -v`, `DROP` or force push without explicit approval.
- Log what AI did, got wrong, and who decided in `docs/ai-log.md`.
