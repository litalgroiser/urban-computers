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
| 2026-12-25 | 2 | Migrations, catalog and mock data loaded to Supabase. A second import added nothing. Rule checks on Supabase ran in a transaction that was rolled back | Claude, by the guide |
| 2026-12-25 | 2 | The first connection failed: Supabase uses its own certificate authority, and the pasted address still had the template brackets around the password. Claude added the public CA certificate instead of turning verification off, and the owner fixed the address | Claude and the owner |
| 2026-12-25 | 2 | Separate limited login `urban_app` for n8n: it cannot change prices or delete orders | Claude, by the guide |
| 2026-12-25 | 3 | Claude wrote the configurator plugin, the shop setup and 8 end-to-end shop tests. All passed. Webhooks are created paused until n8n listens in stage 4 | Claude, by the guide |
| 2026-12-25 | 3 | Claude's first memory setting for WP-CLI had no effect in this image, so the setup stopped in the middle. Fixed with a mounted PHP ini file, also for `shop-cron` | Claude, routine fix |
| 2026-12-25 | 3 | Claude generated an API secret longer than the 43 characters WooCommerce stores, and the save failed silently. The tests caught it. The format was fixed and setup now stops on such a failure | Claude, routine fix |
| 2026-12-25 | 4 | Question 3, a phone order that breaks a rule: hold it and tell the rep. Claude recommended it | The owner accepted Claude's recommendation. Reason in her own words: still to be added |
| 2026-12-25 | 4 | The owner asked why not use her paid n8n Cloud account. Decision: local n8n, because the assignment allows free tools only and the cloud cannot reach the local shop | Claude explained, the owner went with the local n8n |
| 2026-12-25 | 4 | Intake, reconciliation and error workflows built. Checked end to end: 4 flow tests, one test with n8n switched off, 8 shop tests and 22 database tests passed | Claude, by the guide |
| 2026-12-25 | 4 | Claude's first intake workflow failed on a signed message without an order number, most likely the test ping WooCommerce sends when a webhook is activated. Found in the error log, now ignored | Claude, routine fix |
| 2026-12-25 | 4 | Known limit: if an order changes after lab work started, it is only written to the event log. The amount added by a fix is not checked against a payment | Open |
| 2026-12-26 | 5 | Question 4, partial refund: the lab stops until finance decides. Claude recommended it | The owner accepted Claude's recommendation. Reason in her own words: still to be added |
| 2026-12-26 | 5 | Question 5, same phone with another name: mark for a rep to check, do not merge. Claude recommended it | The owner accepted Claude's recommendation. Reason in her own words: still to be added |
| 2026-12-26 | 5 | Claude's mistake: it marked the custom CRM fields as read-only in the field definitions, so EspoCRM silently dropped the internal ID and every update created another record. The end-to-end tests caught it. The fields are now locked on the screen only, the records the sync had created were deleted and sent again, and there are no duplicates | Claude, fix after its own mistake |
| 2026-12-26 | 5 | Assumptions: "bought recently" means 30 days. A won deal in the old file counts as a purchase, so that customer goes to Dana | Claude, default. The owner can change it |
| 2026-12-26 | 5 | Known limits: a rep sees "may be the same customer" in the CRM, but there is no button yet to merge or dismiss. EspoCRM has no Hebrew interface in this image, so only our fields are in Hebrew | Open |
| 2026-12-26 | 6 | Lab board built in Next.js. It reads Postgres on the server only, with the limited login, and the database decides every action. Checked by clicking the real board in Edge on test orders: 4 browser tests, 28 database tests, 8 shop tests and 7 flow tests passed | Claude, by the guide |
| 2026-12-26 | 6 | Claude added two things the guide did not list: orders held before the lab are shown on the board, and a button takes a refunded or cancelled computer off it | Claude, default. The owner can change it |
| 2026-12-26 | 6 | Assumption: allowed time per step is 24 hours for ordering parts, assembly and shipping, 8 hours for installation and testing. Kept in the settings table | Claude, default. The owner can change it |
| 2026-12-26 | 6 | Known limit: the board has no login and does not record who clicked. It listens on 127.0.0.1 only. Production needs users and permissions | Open |
