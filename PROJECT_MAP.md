# TürkEra Takip Paneli — Project Map

This document is a navigation index for coding assistants and contributors. It describes responsibilities and important data flows; it intentionally does not duplicate source code. Verify the referenced implementation before changing behavior.

## Start here

| Need | Start with |
|---|---|
| App boot, routes/tabs, page composition | `src/main.tsx`, `src/App.tsx`, `src/components/Header.tsx` |
| WarEra client requests, response types, client caches | `src/services/wareraApi.ts` |
| Server HTTP endpoints in local development | `server.ts` |
| Vercel API entry points | `api/` |
| Shared server handlers | `src/server/handlers/` |
| Tracked military units | `src/config/trackedArmies.ts` |
| Daily snapshots and persistence | `src/server/services/daily-damage.ts`, `src/lib/supabaseStorage.ts` |
| Player mode rule | `src/lib/playerMode.ts` |
| Factory and worker income / conversion recipes | `src/server/handlers/player-factories.ts` |
| Build, development, type check | `package.json`, `vite.config.ts`, `tsconfig.json` |
| Deployment schedule and function limits | `vercel.json` |

## Main data flows

### Donation tracking

1. When reactivated, `src/components/ManagementDonationTrackingSection.tsx` requests the management overview through `src/services/wareraApi.ts`; its player autocomplete combines the saved 30-day tracked-player directory with members in the current overview response.
2. `src/server/handlers/management-overview.ts` fetches tracked-unit membership, user profiles and donations; it combines current data with daily snapshots and aggregates the overview.
3. `src/server/services/daily-damage.ts` records one player-keyed profile for every player seen in tracked armies during the 30-day window, plus each day's tracked-army membership. The cron currently captures army/player data only; donation target and balance capture is dormant, and new snapshots omit those fields. Its reactivation steps are documented in `docs/donation-tracking-reactivation.md`.
4. `src/lib/supabaseStorage.ts` supports legacy player snapshots and donation balances inside the existing `daily_snapshots.armies` JSONB payload (under `__players`) without a database migration and enforces the 30-day retention policy. Existing historical donation fields expire with their snapshots; new snapshots omit them.
5. The management overview endpoint retains automatic stale-target refresh and donation aggregation for reactivation. The inactive page does not call it; `donations=false` excludes donation processing for other callers.
6. The donation tracking page is currently inactive: its route shows a notice without mounting the component or requesting data. The component and API handlers remain available for reactivation.
7. `src/server/handlers/player-factories.ts` calculates automated-engine and employee income, applying item conversion recipes and input-material costs.
8. Factory location tracking uses the existing `/api/management-overview?view=factory-audit` dispatch to scan active Türkiye and Cameroon citizens, their active company slots, and company regions; `region.getRegionsObject` maps each factory region to its country, with Yaounde and Central Anatolia treated as their initial-country capitals. It does not add a Vercel function.

The canonical tracked unit list is `src/config/trackedArmies.ts`; server and client validation/display should derive from this list, not a hard-coded count.

### Daily damage and player mode

- Cron route: `api/cron/record-daily-damage.ts` → `src/server/services/daily-damage.ts`.
- The same daily snapshot cron records total XP for every citizen in the Türkiye, Azerbaijan, and Cameroon rosters; the `__xpPlayers` payload shares the existing `daily_snapshots` JSONB storage and its 30-day retention. `/api/daily-damage-snapshots?xpHistory=true` serves the management leaderboard and per-player chart through `src/components/ManagementXpTrackingSection.tsx`.
- On the Sunday game-day close (the existing Monday 02:55 TSİ cron run before reset), the same snapshot stores the combined weekly damage ranking, including the two manually tracked players. The JSONB archive uses the existing 30-day snapshots; `/api/daily-damage-snapshots?weeklyDamageHistory=true` returns the last four archived weeks for viewing/copying.
- Shared snapshots: player profiles are keyed once per user while daily army membership is stored separately; `src/lib/supabaseStorage.ts` handles backward-compatible persistence and `src/lib/dailyDamage.ts` resolves legacy and current snapshot shapes.
- One daily cron snapshot at 02:55 TSİ (23:55 UTC) archives the combined daily damage for all tracked armies in `all_armies_daily_damage`, separate from the 30-day player snapshots. It runs before the 03:00 TSİ game-day boundary. `/api/all-armies-daily-summary?history=true` serves this history to the selectable 7-day, 30-day, week, and month chart in `src/components/ManagementArmyTrackingSection.tsx`.
- Create the long-lived aggregate table by running `scripts/create-all-armies-daily-damage-table.sql` in Supabase; the cron backfills eligible totals from the retained snapshots when it next runs.
- Economy/combat mode classification: `src/lib/playerMode.ts`; mode-sensitive profile flows use `user.getUserById` because `user.getUserLite` no longer includes skills. Consumers include daily snapshots, management handlers, country statistics, and military-unit data.
- Snapshot dates are retained for 30 days. Check the `Europe/Istanbul` game-day offset/reset logic before changing date calculations.
- Local Express routes are separately defined in `server.ts`; when changing cron/snapshot behavior, compare the local route with the Vercel API route.

### WarEra token and API access

- `src/lib/wareraTokens.ts` reads server-side `WARERA_API_TOKEN` / `WARERA_API_TOKENS` and rotates available tokens.
- `src/services/wareraApi.ts` contains browser-facing fetch functions, response interfaces and client-side cache behavior.
- `server.ts` and handlers under `src/server/handlers/` proxy upstream API requests; keep secrets server-side.
- A user-provided key is stored locally by the browser API-key UI (`src/components/ApiKeySection.tsx`) and sent to the server through request headers.

## Feature-to-file map

### App shell and shared UI

| Feature | Files |
|---|---|
| App entry and navigation state | `src/main.tsx`, `src/App.tsx`, `src/components/Header.tsx` |
| Landing dashboard and quick navigation | `src/components/LandingPage.tsx`; `/` and `/ana-sayfa` |
| Global styling and types | `src/index.css`, `src/types.ts` |
| API key entry | `src/components/ApiKeySection.tsx`, `src/services/wareraApi.ts` |
| Common icons/formatting | `src/components/TurkEraLogo.tsx`, `src/components/DestinationFlag.tsx`, `src/utils/formatters.ts` |

### Economy, donations and country data

| Feature | Files |
|---|---|
| Donation table, weekly totals, filters, settings, exports (currently inactive) | `src/components/ManagementDonationTrackingSection.tsx`, `src/App.tsx` |
| Donation calculation details and company breakdown | `src/components/DonationCalculationModal.tsx` |
| Company/factory and employee revenue calculations | `src/server/handlers/player-factories.ts`, `api/player-factories.ts` |
| Bulk company calculation client | `src/services/wareraApi.ts` (`fetchPlayerCompanyCalculations`) |
| Market prices | `src/components/MarketPricesSection.tsx`, `src/server/handlers/player-factories.ts` |
| Country statistics | `src/components/CountryStatsPanel.tsx`, `src/server/handlers/country-stats.ts`, `src/config/countryStatsArmies.ts` |
| Country tracking, citizens and management intelligence | `src/components/ManagementIntelligenceSections.tsx`, `src/server/handlers/management-intelligence.ts` |
| Türkiye / Cameroon citizen factory locations | `src/components/ManagementIntelligenceSections.tsx`, `src/server/handlers/management-intelligence.ts` (`factory-audit` view) |
| Treasury | `src/components/ManagementTreasurySection.tsx`, `src/server/handlers/management-treasury.ts` |
| Donation and PDF reports | `src/services/donationReportGenerator.ts`, `src/services/pdfReportGenerator.ts`, `src/utils/exportPdf.ts`, `src/utils/exportCountryPdf.ts` |

### Military, damage and tools

| Feature | Files |
|---|---|
| Army overview / army member table | `src/components/ManagementArmyTrackingSection.tsx`, `src/components/ArmyStatsTable.tsx`, `src/server/handlers/mu-data.ts` |
| Daily citizen XP history and four-week damage ranking archive | `src/components/ManagementXpTrackingSection.tsx`, `src/components/ManagementIntelligenceSections.tsx`, `src/server/services/daily-damage.ts`, `src/server/handlers/management-intelligence.ts`, `src/server/handlers/daily-damage-snapshots.ts`, `src/lib/supabaseStorage.ts` |
| Military overview and details | `src/components/MilitaryOverviewSection.tsx`, `src/components/MilitaryDetailsSection.tsx`, `src/server/handlers/military-overview.ts`, `src/server/handlers/military-details.ts` |
| Combat telemetry, daily damage, and all-armies damage history | `src/components/DailyDamageTelemetrySection.tsx`, `src/components/ManagementArmyTrackingSection.tsx`, `src/components/AllianceDamageSection.tsx`, `src/server/handlers/combat-telemetry.ts`, `src/server/handlers/all-armies-daily-summary.ts`, `src/server/services/daily-damage.ts` |
| Türkiye and Cameroon active wars / country damage bonuses | `src/components/ManagementIntelligenceSections.tsx`, `src/server/handlers/management-intelligence.ts` (`country-wars` view through the existing management endpoint) |
| Potential damage / combat classification | `src/lib/potentialDamage.ts`, `src/lib/dailyDamage.ts` |
| Level and prestige tools | `src/components/LevelCalculatorSection.tsx`, `src/components/PrestigeDamageOptimizerSection.tsx`, `src/utils/levelProgression.ts`, `src/utils/prestigeOptimizer.ts` |
| Damage optimization tool | `src/components/DamageOptimizationSection.tsx` hosts the reference UI at `public/damage-optimizer/reference/simple_dmg.html`; original calculation engines are `public/damage-optimizer/js/damage.js` and `crews.js`, run through `damage_worker.js`. `api.js` proxies WarEra requests through the existing `/api/warera-proxy`; `src/server/handlers/reference-damage-data.ts` adapts game rules, item prices, and Supabase `price_data` for the reference model through `src/server/handlers/damage-optimization.ts` (`?tool=damage&data=market|values`). No Vercel function entry was added. The prior TS model under `src/lib/damage/` remains in the repository but is not the active page calculation engine. |
| Shared management API dispatch | `src/server/handlers/management-overview.ts` |

## API entry points

Vercel function files in `api/` are thin entry points. Implementations generally live in `src/server/handlers/`.
The Vercel Hobby limit is currently met exactly: 12 API entry files and one daily cron schedule. Consolidate an existing entry point before adding another function or cron.

| Endpoint | Entry / implementation |
|---|---|
| `/api/management-overview` | `api/management-overview.ts` → `src/server/handlers/management-overview.ts`; also dispatches management intelligence and treasury views |
| `/api/health` | `api/health.ts` |
| `/api/player-factories` | `api/player-factories.ts` → `src/server/handlers/player-factories.ts` |
| `/api/cron/record-daily-damage` | `api/cron/record-daily-damage.ts` → `src/server/services/daily-damage.ts`; one daily schedule at 02:55 TSİ |
| `/api/daily-damage-snapshots` | `api/daily-damage-snapshots.ts` → `src/server/handlers/daily-damage-snapshots.ts`; `?xpHistory=true` returns citizen XP history and `?weeklyDamageHistory=true` returns the four-week ranking archive |
| `/api/all-armies-daily-summary` | `api/all-armies-daily-summary.ts` → `src/server/handlers/all-armies-daily-summary.ts`; `?history=true&from=YYYY-MM-DD&to=YYYY-MM-DD` reads archived totals |
| `/api/combat-telemetry` | `api/combat-telemetry.ts` → `src/server/handlers/combat-telemetry.ts` |
| `/api/country-stats` | `api/country-stats.ts` → `src/server/handlers/country-stats.ts` |
| `/api/military-overview` | `api/military-overview.ts` → `src/server/handlers/military-overview.ts` |
| `/api/military-details` | `api/military-details.ts` → `src/server/handlers/military-details.ts` |
| `/api/mu-data` | `api/mu-data.ts` → `src/server/handlers/mu-data.ts` |
| `/api/warera-proxy` | `api/warera-proxy.ts`; local implementation also exists in `server.ts`; `?tool=damage` dispatches to `src/server/handlers/damage-optimization.ts` so the Hobby function count stays unchanged |

Local development uses the Express routes in `server.ts`; it is not just a wrapper around every Vercel handler. Confirm both paths when modifying an endpoint used in both environments.

## Persistence, configuration and scripts

| Concern | Files |
|---|---|
| Supabase client, snapshots, cache | `src/lib/supabaseStorage.ts`, `src/services/supabaseStorage.ts` |
| Tracked armies and country-stat units | `src/config/trackedArmies.ts`, `src/config/countryStatsArmies.ts` |
| Daily snapshot processing | `src/server/services/daily-damage.ts` |
| Vercel cron schedule / function limits | `vercel.json` |
| Optional management cache SQL | `scripts/create-management-cache-table.sql` |
| All-armies daily damage history table | `scripts/create-all-armies-daily-damage-table.sql` |
| Snapshot/backfill utilities | `scripts/seed-yesterday-baseline.ts`, `scripts/backfill-dtx-daily-baseline.ts`, `scripts/backfill-mu-member-baseline.ts` |
| Local development and build scripts | `package.json`, `server.ts` |

## Change and validation guide

- Follow the active code path from UI → `src/services/wareraApi.ts` → API entry → handler/service before changing behavior.
- Keep tracked-army behavior configuration-driven; avoid duplicating IDs or counts.
- For donation target changes, inspect both cron snapshot production and historical-date consumption in the management overview and donation component.
- For API changes, verify both Vercel `api/` and local `server.ts` paths when applicable.
- Available checks: `npm run lint` (TypeScript), `npm run build` (Vite client + bundled server), and `npm test` (damage calculation unit tests).
- Damage calculation unit tests: `npm test` runs `src/lib/damage/optimizer.test.ts` with Node's built-in test runner through existing `tsx`.
- Never put API tokens or Supabase service-role credentials in client code or documentation.
