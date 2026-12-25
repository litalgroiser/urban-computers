# AI log

| Date | Stage | What happened | Who decided |
|---|---|---|---|
| 2026-12-25 | 0 | Claude Code created the project structure from a guide supplied through Focus AI | The owner approved starting in this folder |
| 2026-12-25 | 0 | Claude flagged that `compose.yaml` requires the CRM passwords even when the CRM profile is off. Reproduced on 2026-12-25 with empty values: `docker compose config` fails. `scripts/init-env.mjs` always fills them, so both modes validate | Claude, routine fix |
| 2026-12-25 | 1 | Question 1, what to solve first: invalid orders and refunds that never reach the lab. Claude recommended it | The owner accepted Claude's recommendation. Reason in her own words: still to be added |
| 2026-12-25 | 1 | Question 2, which CRM: EspoCRM, running locally. Claude recommended it | The owner accepted Claude's recommendation. Reason in her own words: still to be added |
| 2026-12-25 | 2 | First full start: `crm-daemon` from the supplied `compose.yaml` exited because it started before EspoCRM finished installing. Claude read its start script, added a health check to `crm` and made the daemon wait for it. It stayed up after the fix | Claude, routine fix |
| 2026-12-25 | 2 | Claude first chose `exceljs`, and `npm audit` reported 3 known vulnerabilities in it and its dependencies. Replaced with `read-excel-file` and `write-excel-file`, 0 reported | Claude, routine fix |
| 2026-12-25 | 2 | Claude wrote the `urban` schema, the rule functions and the import, and tested them on a throwaway local Postgres: 17 checks passed. Not run on Supabase yet | Claude. Partial refunds freeze the lab and same phone with another name goes to a check, both provisional until questions 4 and 5 |
