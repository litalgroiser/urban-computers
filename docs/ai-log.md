# AI log

| Date | Stage | What happened | Who decided |
|---|---|---|---|
| 2026-12-25 | 0 | Claude Code created the project structure from a guide supplied through Focus AI | The owner approved starting in this folder |
| 2026-12-25 | 0 | Claude flagged that `compose.yaml` requires the CRM passwords even when the CRM profile is off. Reproduced on 2026-12-25 with empty values: `docker compose config` fails. `scripts/init-env.mjs` always fills them, so both modes validate | Claude, routine fix |
