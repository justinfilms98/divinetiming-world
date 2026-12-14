# Dependency Batch 3 — remediation plan (2026-12-14)

**Status (applied on `security/dep-batch-3-apply`):** overrides for `gaxios@7.3.1`, `ws@8.23.2`, `qs@6.17.2`.  
`npm audit --omit=dev` went from **8 → 0**. ffmpeg patch still applies. Do not run `npm audit fix --force`.

Baseline: staging checkpoint **`6b91237`** / Next.js **16.5.1**. Verified with `npm audit --omit=dev` and npm registry versions on 2026-12-14.

## Current runtime findings (omit=dev)

| Package | Severity | Installed path | Advisories / range | Compatible target |
|---|---|---|---|---|
| `cross-spawn` | critical | `googleapis` → `google-auth-library` → `gaxios@7.1.3` → `rimraf` → `glob` → `foreground-child` → `cross-spawn@7.0.6` | GHSA Windows spawn issues; affected `7.0.0`–`7.1.0` | Prefer **removing** the chain via `gaxios` ≥ **7.3.1** (no `rimraf`). Latest `cross-spawn` is 8.x — not required if chain is gone |
| `gaxios` | moderate (via rimraf) | same | inherits rimraf/glob | **7.3.1+** (`google-auth-library` allows `^7.0.0`) |
| `rimraf` / `glob` / `minimatch` / `brace-expansion` | high/moderate | under `gaxios@7.1.3` | cleared when gaxios drops rimraf | N/A after gaxios bump |
| `ws` | high | `@supabase/supabase-js` → `@supabase/realtime-js` → `ws@8.18.3` | affected through `8.22.2` | **≥ 8.23.0** (latest 8.23.2). Site opens no Realtime channels today |
| `qs` | moderate | `stripe`, `googleapis-common` → `qs@6.14.0` | affected `≤6.16.0` | **≥ 6.16.1** (latest 6.17.2), lockfile-only within existing ranges |

## Reachability

- **Visitor-facing:** none of these are called with attacker-controlled spawn/glob/parse on public routes today.
- **Admin Google Drive/YouTube:** uses `googleapis` HTTP client; vulnerable `rimraf`/`cross-spawn` path is transitive filesystem tooling, not our call surface — still worth removing.
- **Stripe:** not live; `qs` used for outbound encoding.

## Minimal upgrade steps (separate implementation PR)

1. Branch from current staging tip after Batch A approval.
2. `npm update gaxios` (confirm lockfile shows `≥7.3.1` and **no** `rimraf` under it).
3. `npm update ws qs` within declared ranges; confirm `ws ≥ 8.23.0` and `qs ≥ 6.16.1`.
4. Re-run `npm audit --omit=dev`, full test suite, staging preview smoke (admin Drive optional).
5. Do **not** use `--force`. Do not downgrade `eslint-config-next` / Next.js.

## Out of scope

- Next.js December 15 security patch (separate same-day bump on 16.5.x).
- Dev-only audit findings.
- Major upgrades of `googleapis` / `stripe` / `@supabase/*` unless a lockfile bump is insufficient.
