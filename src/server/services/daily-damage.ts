// Vercel Serverless Function / Cron Job: GET /api/cron/record-daily-damage
// Runs daily at 02:55 to snapshot army damage and player modes.

import fs from "fs";
import path from "path";
import {
  saveAllArmiesDailyDamageHistory,
  saveSnapshotToSupabase,
  fetchSnapshotsFromSupabase,
  isSupabaseConnected,
} from "../../lib/supabaseStorage.js";
import type { AllArmiesDailyDamageRecord } from "../../lib/supabaseStorage.js";
import { TRACKED_ARMIES } from "../../config/trackedArmies.js";
import {
  calculateDailyDamageFromSnapshot,
  getSnapshotArmyMemberIds,
  getSnapshotPlayer,
  getSnapshotPlayers,
} from "../../lib/dailyDamage.js";
import { calculatePlayerSkillMode } from "../../lib/playerMode.js";
import { calculatePlayerCompanyRevenue } from "../handlers/player-factories.js";
import { recordWeeklyDamageRankingSnapshot } from "../handlers/management-intelligence.js";
import type { DailySnapshotRecord } from "../../lib/supabaseStorage.js";
export { isSupabaseConnected };

const PRESET_MILITARY_UNITS = TRACKED_ARMIES;
const GAME_DAY_RESET_MS = 3 * 60 * 60 * 1000;
const XP_COUNTRY_TARGETS = [
  { key: "tr", label: "Türkiye", codes: ["tr", "tur"], name: /turkiye|turkey/i },
  { key: "az", label: "Azerbaycan", codes: ["az"], name: /azerbaycan|azerbaijan/i },
  { key: "cm", label: "Kamerun", codes: ["cm", "cmr"], name: /kamerun|cameroon/i },
];
const XP_ROSTER_PAGE_LIMIT = 20;

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex++;
        results[index] = await mapper(items[index]);
      }
    }),
  );
  return results;
}

import { getNextWarEraToken, getWarEraTokens } from "../../lib/wareraTokens.js";

async function fetchWarEra(url: string) {
  const token = getNextWarEraToken();
  return fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    },
  });
}

function unpackWarEraResponse(payload: any): any {
  if (payload?.error) throw new Error(payload.error?.json?.message || payload.error?.message || "WarEra API yanıtı başarısız.");
  const data = payload?.result?.data;
  return data && typeof data === "object" && "json" in data ? data.json : data?.data ?? data ?? payload;
}

function listFromWarEraResponse(value: any): any[] {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.items)) return value.items;
  if (Array.isArray(value?.countries)) return value.countries;
  return [];
}

async function captureCitizenXpSnapshot() {
  let countryResponse = await fetch("https://api3.warera.io/trpc/country.getAllCountries", {
    headers: { Accept: "application/json" },
  });
  if (countryResponse.status === 429 || countryResponse.status >= 500) {
    countryResponse = await fetchWarEra("https://api2.warera.io/trpc/country.getAllCountries");
  }
  if (!countryResponse.ok) throw new Error(`Ülke listesi alınamadı (${countryResponse.status}).`);
  const countries = listFromWarEraResponse(unpackWarEraResponse(await countryResponse.json()));
  const targets = XP_COUNTRY_TARGETS.flatMap((target) => {
    const country = countries.find((item: any) => {
      const code = String(item?.code || "").toLowerCase();
      const name = String(item?.name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ı/g, "i").toLowerCase();
      return target.codes.includes(code) || target.name.test(name);
    });
    const countryId = country?._id || country?.id;
    return countryId ? [{ ...target, countryId: String(countryId) }] : [];
  });
  if (targets.length !== XP_COUNTRY_TARGETS.length) {
    throw new Error("Türk topluluğu vatandaş ülkelerinden biri WarEra API yanıtında bulunamadı.");
  }

  const rosters = await mapWithConcurrency(targets, 3, async (target) => {
    const ids: string[] = [];
    let cursor: string | null = null;
    let complete = false;
    let errorMessage: string | undefined;
    try {
      for (let page = 0; page < XP_ROSTER_PAGE_LIMIT; page++) {
        const input = { countryId: target.countryId, limit: 100, ...(cursor ? { cursor } : {}) };
        const url = `https://api2.warera.io/trpc/user.getUsersByCountry?input=${encodeURIComponent(JSON.stringify(input))}`;
        const response = await fetchWarEra(url);
        if (!response.ok) throw new Error(`Vatandaş listesi alınamadı (${response.status}).`);
        const result = unpackWarEraResponse(await response.json());
        const items = listFromWarEraResponse(result);
        for (const row of items) {
          const id = String(row?._id || row?.id || (typeof row === "string" ? row : ""));
          if (id) ids.push(id);
        }
        cursor = result?.nextCursor ? String(result.nextCursor) : null;
        if (!cursor || !items.length) {
          complete = true;
          break;
        }
      }
    } catch (error) {
      console.warn(`XP takibi için ${target.label} vatandaş listesi tamamlanamadı:`, error);
      errorMessage = error instanceof Error ? error.message : "Vatandaş listesi alınamadı.";
    }
    return { ...target, ids: Array.from(new Set(ids)), complete, error: errorMessage };
  });

  const playerCountries = new Map<string, { key: string; label: string }>();
  for (const roster of rosters) {
    for (const userId of roster.ids) playerCountries.set(userId, { key: roster.key, label: roster.label });
  }
  const userIds = Array.from(playerCountries.keys());
  const chunks: string[][] = [];
  for (let index = 0; index < userIds.length; index += 25) chunks.push(userIds.slice(index, index + 25));
  const profileBatches = await mapWithConcurrency(chunks, 6, async (chunk) => {
    try {
      const procedure = "user.getUserLite";
      const endpoints = chunk.map(() => procedure).join(",");
      const input = Object.fromEntries(chunk.map((userId, index) => [String(index), { userId }]));
      const url = `https://api2.warera.io/trpc/${endpoints}?batch=1&input=${encodeURIComponent(JSON.stringify(input))}`;
      const response = await fetchWarEra(url);
      if (!response.ok) throw new Error(`Oyuncu XP profilleri alınamadı (${response.status}).`);
      const payload = await response.json();
      if (!Array.isArray(payload) || payload.length !== chunk.length) throw new Error("Oyuncu XP profili yanıtı eksik.");
      return payload.map((item, index) => {
        try {
          const profile = unpackWarEraResponse(item);
          const xp = Number(profile?.leveling?.xp);
          const level = Number(profile?.leveling?.level);
          if (!Number.isFinite(xp) || !Number.isFinite(level)) return null;
          const userId = String(profile?._id || profile?.id || chunk[index]);
          const country = playerCountries.get(userId) || playerCountries.get(chunk[index]);
          if (!country) return null;
          return [userId, {
            username: String(profile?.username || userId),
            countryKey: country.key,
            countryName: country.label,
            xp,
            level,
          }] as const;
        } catch {
          return null;
        }
      });
    } catch (error) {
      console.warn(`XP profili alınamadı (${chunk.length} vatandaş):`, error);
      return chunk.map(() => null);
    }
  });

  const players = Object.fromEntries(profileBatches.flat().filter((entry): entry is NonNullable<typeof entry> => Boolean(entry)));
  const failedProfiles = userIds.length - Object.keys(players).length;
  return {
    players,
    trackedPlayers: userIds.length,
    failedProfiles,
    countries: rosters.map((roster) => ({
      key: roster.key,
      label: roster.label,
      complete: roster.complete,
      players: roster.ids.length,
      ...(roster.error ? { error: roster.error } : {}),
    })),
    complete: rosters.every((roster) => roster.complete) && failedProfiles === 0,
    error: rosters.map((roster) => roster.error).filter(Boolean).join(" ") || undefined,
  };
}

function getSnapshotGameDate(snapshotDate: string, snapshot: any) {
  const timestamp = Number(snapshot?.timestamp);
  return Number.isFinite(timestamp) && timestamp > 0
    ? new Date(timestamp - GAME_DAY_RESET_MS).toISOString().slice(0, 10)
    : snapshotDate;
}

function shiftGameDate(date: string, days: number) {
  const shifted = new Date(`${date}T00:00:00.000Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

function previousGameWeekStart(date: string) {
  const monday = new Date(`${date}T00:00:00.000Z`);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7) - 7);
  return monday.toISOString().slice(0, 10);
}

async function fetchCountryDonationsByDate(
  startDatesByUser: Map<string, string>,
  endDate: string,
) {
  const startedAt = Date.now();
  const paymentsByUserDate = new Map<string, Map<string, number>>();
  const completeUserIds = new Set<string>();
  const userIds = Array.from(startDatesByUser.keys());
  const batches: string[][] = [];
  for (let index = 0; index < userIds.length; index += 8) {
    batches.push(userIds.slice(index, index + 8));
  }

  await mapWithConcurrency(batches, 4, async (batch) => {
    const cursors = new Map<string, string | null>();
    batch.forEach((userId) => cursors.set(userId, null));
    try {
      for (let page = 0; page < 12 && cursors.size > 0; page++) {
        const pageUserIds = Array.from(cursors.keys());
        const endpoints = pageUserIds
          .map(() => "transaction.getPaginatedTransactions")
          .join(",");
        const batchInput: Record<string, {
          userId: string;
          transactionType: "donation";
          limit: number;
          cursor?: string;
        }> = {};
        pageUserIds.forEach((userId, index) => {
          const cursor = cursors.get(userId);
          batchInput[String(index)] = {
            userId,
            transactionType: "donation",
            limit: 100,
            ...(cursor ? { cursor } : {}),
          };
        });

        const url = `https://api2.warera.io/trpc/${endpoints}?batch=1&input=${encodeURIComponent(JSON.stringify(batchInput))}`;
        const response = await fetchWarEra(url);
        if (!response.ok) {
          throw new Error(`Donation request failed (${response.status})`);
        }
        const payload = await response.json();
        const results = Array.isArray(payload) ? payload : [payload];
        if (results.length !== pageUserIds.length) {
          throw new Error("Donation batch response is incomplete");
        }

        results.forEach((item: any, index: number) => {
          const userId = pageUserIds[index];
          const data = item?.result?.data?.json || item?.result?.data;
          const items = data?.items;
          if (!userId || !Array.isArray(items)) {
            throw new Error("Donation response is invalid");
          }

          let oldestGameDate = "9999-12-31";
          for (const transaction of items) {
            if (!transaction?.createdAt ||
              (transaction.buyerId && transaction.buyerId !== userId)) continue;
            const timestamp = new Date(transaction.createdAt).getTime();
            if (!Number.isFinite(timestamp)) continue;
            const gameDate = new Date(timestamp - GAME_DAY_RESET_MS)
              .toISOString()
              .slice(0, 10);
            if (gameDate < oldestGameDate) oldestGameDate = gameDate;
            if (
              gameDate < (startDatesByUser.get(userId) || "") ||
              gameDate > endDate
            ) continue;

            const sellerMuId = String(transaction.sellerMuId || "");
            const sellerCountryId = String(transaction.sellerCountryId || "");
            const amount = Number(
              transaction.money ?? transaction.amount ?? transaction.value ?? 0,
            );
            if (sellerMuId || !sellerCountryId || !Number.isFinite(amount) || amount <= 0) {
              continue;
            }
            const userPayments = paymentsByUserDate.get(userId) || new Map();
            userPayments.set(gameDate, (userPayments.get(gameDate) || 0) + amount);
            paymentsByUserDate.set(userId, userPayments);
          }

          const nextCursor = data?.nextCursor ? String(data.nextCursor) : null;
          const startDate = startDatesByUser.get(userId) || "";
          if (!nextCursor || !items.length || oldestGameDate < startDate) {
            cursors.delete(userId);
            completeUserIds.add(userId);
          } else {
            cursors.set(userId, nextCursor);
          }
        });
      }

      for (const userId of cursors.keys()) {
        console.warn(
          `Donation history pagination limit reached for ${userId}; keeping the previous balance.`,
        );
      }
    } catch (error) {
      console.warn(
        `Could not read country donation history for batch (${batch.length} players); keeping previous balances:`,
        error,
      );
    }
  });

  return {
    paymentsByUserDate,
    completeUserIds,
    durationMs: Date.now() - startedAt,
  };
}

// In-memory global store as well as file backup
declare global {
  var __DAILY_DAMAGE_SNAPSHOTS__: Record<string, any> | undefined;
}

export function getSnapshotsFilePath(): string {
  const dir = path.join(process.cwd(), "data");
  if (!fs.existsSync(dir)) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (_) {}
  }
  return path.join(dir, "daily_snapshots.json");
}

export function readSnapshotsFromDisk(): Record<string, any> {
  if (global.__DAILY_DAMAGE_SNAPSHOTS__) {
    return global.__DAILY_DAMAGE_SNAPSHOTS__;
  }
  try {
    const filePath = getSnapshotsFilePath();
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, "utf-8");
      const parsed = JSON.parse(content);
      global.__DAILY_DAMAGE_SNAPSHOTS__ = parsed;
      return parsed;
    }
  } catch (err) {
    console.error("Error reading snapshots from disk:", err);
  }
  return {};
}

export function writeSnapshotsToDisk(data: Record<string, any>) {
  global.__DAILY_DAMAGE_SNAPSHOTS__ = data;
  try {
    const filePath = getSnapshotsFilePath();
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
  } catch (err) {
    console.error("Error writing snapshots to disk:", err);
  }
}

function getPreviousDate(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

function calculateAllArmiesDailyDamage(
  snapshotDate: string,
  snapshot: any,
  baselineDate: string | null,
  baselineSnapshot: any,
  trackedArmyIds: string[],
  freshProfileIds?: Set<string>,
): AllArmiesDailyDamageRecord {
  const capturedAt = String(snapshot?.iso || new Date(snapshot?.timestamp || Date.now()).toISOString());
  const trackedArmyCount = trackedArmyIds.filter((id) => snapshot?.armies?.[id]).length;
  const consecutiveBaseline = baselineDate === getPreviousDate(snapshotDate);
  let isComplete =
    consecutiveBaseline &&
    trackedArmyCount === trackedArmyIds.length &&
    trackedArmyIds.every((id) => Boolean(baselineSnapshot?.armies?.[id]));
  let totalDamage = 0;

  for (const armyId of trackedArmyIds) {
    if (!snapshot?.armies?.[armyId]) continue;
    for (const userId of getSnapshotArmyMemberIds(snapshot, armyId)) {
      const currentPlayer = getSnapshotPlayer(snapshot, userId);
      const baselinePlayer = getSnapshotPlayer(baselineSnapshot, userId);
      if (!currentPlayer || (freshProfileIds && !freshProfileIds.has(userId))) {
        isComplete = false;
        continue;
      }
      if (!baselinePlayer) isComplete = false;
      totalDamage += calculateDailyDamageFromSnapshot(
        Number(currentPlayer.weeklyDamage || 0),
        baselinePlayer?.weeklyDamage,
      );
    }
  }

  return {
    date: snapshotDate,
    totalDamage,
    trackedArmyCount,
    expectedArmyCount: trackedArmyIds.length,
    isComplete,
    capturedAt,
  };
}

export function getAllArmiesDailyDamageHistoryRecords(
  snapshots: Record<string, any>,
  trackedArmyIds: string[],
): AllArmiesDailyDamageRecord[] {
  const dates = Object.keys(snapshots).sort().slice(-30);
  const datesByValue = new Set(dates);
  return dates.flatMap((date, index) => {
    const snapshot = snapshots[date];
    const saved = snapshot?.allArmiesDailyDamage;
    if (saved && Number.isFinite(Number(saved.totalDamage))) {
      return [{
        date,
        totalDamage: Number(saved.totalDamage),
        trackedArmyCount: Number(saved.trackedArmyCount || 0),
        expectedArmyCount: Number(saved.expectedArmyCount || trackedArmyIds.length),
        isComplete: Boolean(saved.isComplete),
        capturedAt: String(saved.capturedAt || snapshot.iso || date),
      }];
    }

    const baselineDate = dates[index - 1];
    if (!baselineDate || !datesByValue.has(getPreviousDate(date))) return [];
    return [calculateAllArmiesDailyDamage(
      date,
      snapshot,
      baselineDate,
      snapshots[baselineDate],
      trackedArmyIds,
    )];
  });
}

export async function readSnapshotsWithSupabase(): Promise<
  Record<string, any>
> {
  let diskStore = readSnapshotsFromDisk();

  try {
    const supabaseStore = await fetchSnapshotsFromSupabase(30);
    if (supabaseStore && Object.keys(supabaseStore).length > 0) {
      const merged = { ...diskStore, ...supabaseStore };
      const dates = Object.keys(merged).sort().slice(-30);
      const retained = Object.fromEntries(dates.map((date) => [date, merged[date]]));
      global.__DAILY_DAMAGE_SNAPSHOTS__ = retained;
      return retained;
    } else if (
      isSupabaseConnected() &&
      diskStore &&
      Object.keys(diskStore).length > 0
    ) {
      // Supabase is empty: auto-sync local reference baseline to Supabase
      for (const d of Object.keys(diskStore)) {
        try {
          await saveSnapshotToSupabase(diskStore[d]);
        } catch (_) {}
      }
    }
  } catch (err) {
    console.error("Error fetching snapshots from Supabase:", err);
  }

  const dates = Object.keys(diskStore || {}).sort().slice(-30);
  diskStore = Object.fromEntries(dates.map((date) => [date, diskStore[date]]));
  global.__DAILY_DAMAGE_SNAPSHOTS__ = diskStore;
  return diskStore;
}

export async function getCitizenXpTrackingHistory() {
  const store = await readSnapshotsWithSupabase();
  const dates = Object.keys(store).sort().filter((date) => Boolean(store[date]?.xpTracking)).slice(-30);
  const players = new Map<string, {
    userId: string;
    username: string;
    countryKey: string;
    countryName: string;
    points: Array<{ date: string; xp: number; level: number }>;
  }>();

  for (const date of dates) {
    const snapshotPlayers = store[date]?.xpPlayers || {};
    for (const [userId, player] of Object.entries(snapshotPlayers) as [string, any][]) {
      const xp = Number(player?.xp);
      const level = Number(player?.level);
      if (!Number.isFinite(xp) || !Number.isFinite(level)) continue;
      const entry = players.get(userId) || {
        userId,
        username: String(player?.username || userId),
        countryKey: String(player?.countryKey || ""),
        countryName: String(player?.countryName || ""),
        points: [],
      };
      entry.username = String(player?.username || entry.username);
      entry.countryKey = String(player?.countryKey || entry.countryKey);
      entry.countryName = String(player?.countryName || entry.countryName);
      entry.points.push({ date, xp, level });
      players.set(userId, entry);
    }
  }

  return {
    success: true,
    dates,
    latestDate: dates[dates.length - 1] || null,
    totalSnapshots: dates.length,
    tracking: dates.map((date) => ({
      date,
      ...(store[date]?.xpTracking || {
        complete: false,
        trackedPlayers: 0,
        failedProfiles: 0,
        countries: [],
        error: "Bu tarihte XP snapshot kaydı bulunamadı.",
      }),
    })),
    players: Array.from(players.values()).sort((left, right) => left.username.localeCompare(right.username, "tr")),
  };
}

export async function getWeeklyDamageRankingHistory() {
  const store = await readSnapshotsWithSupabase();
  const rankings = Object.entries(store)
    .flatMap(([date, snapshot]: [string, any]) => snapshot?.weeklyDamageRanking
      ? [{ ...snapshot.weeklyDamageRanking, snapshotDate: date }]
      : [])
    .sort((left, right) => String(right.weekEnding).localeCompare(String(left.weekEnding)))
    .slice(0, 4);
  return { success: true, rankings };
}

export async function snapshotAllArmies(
  options: { captureDonationTargets?: boolean } = {},
) {
  const startedAt = Date.now();
  const captureDonationTargets = options.captureDonationTargets === true;
  const now = new Date();
  const dateStr = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Istanbul",
  }).format(now);
  const timestamp = now.getTime();
  const gameDate = new Date(timestamp - GAME_DAY_RESET_MS)
    .toISOString()
    .slice(0, 10);
  const isWeeklyRankingCaptureDay = new Date(`${gameDate}T00:00:00.000Z`).getUTCDay() === 0;
  const completedGameDate = shiftGameDate(gameDate, -1);
  const capturedAt = now.toISOString();

  let phaseStartedAt = Date.now();
  const weeklyDamageRankingPromise = isWeeklyRankingCaptureDay
    ? recordWeeklyDamageRankingSnapshot(gameDate).catch((error) => {
        console.error("Could not capture Sunday weekly damage ranking:", error);
        return undefined;
      })
    : Promise.resolve(undefined);
  const xpCapturePromise = captureCitizenXpSnapshot().catch((error) => {
    console.warn("Daily citizen XP snapshot could not be collected:", error);
    return {
      players: {},
      trackedPlayers: 0,
      failedProfiles: 0,
      countries: [],
      complete: false,
      error: error instanceof Error ? error.message : "Vatandaş XP verisi alınamadı.",
    };
  });
  let currentStore = await readSnapshotsWithSupabase();
  const loadSnapshotsMs = Date.now() - phaseStartedAt;
  const donationSnapshotsByUser = new Map<
    string,
    Promise<NonNullable<DailySnapshotRecord["armies"][string]["members"][string]["donationTargetSnapshot"]>>
  >();
  const latestDonationBalances = new Map<string, {
    date: string;
    balance: number;
    player: any;
  }>();
  if (captureDonationTargets) {
    for (const snapshot of Object.values(currentStore).sort(
      (snapshotA: any, snapshotB: any) => Number(snapshotA?.timestamp) - Number(snapshotB?.timestamp),
    )) {
      for (const [userId, player] of Object.entries(getSnapshotPlayers(snapshot))) {
        const balanceDate = String((player as any)?.donationBalanceDate || "");
        const balance = Number((player as any)?.donationBalance);
        if (!balanceDate || !Number.isFinite(balance)) continue;
        const previousBalance = latestDonationBalances.get(userId);
        if (!previousBalance || balanceDate >= previousBalance.date) {
          latestDonationBalances.set(userId, {
            date: balanceDate,
            balance,
            player,
          });
        }
      }
    }
  }
  const getDonationTargetSnapshot = (user: any, existingToday?: any) => {
    const userId = String(user?._id || user?.id || "");
    const existing = donationSnapshotsByUser.get(userId);
    if (existing) return existing;

    const snapshotPromise = (async () => {
      const mode = calculatePlayerSkillMode(user);
      const savedLevel = Number(user?.leveling?.level || user?.level || 1);
      const savedPrestigeLevel = Number(user?.leveling?.prestigeLevel || 0);
      const savedWealth = Number(user?.rankings?.userWealth?.value ?? user?.wealth ?? 0);
      const lastActiveValue = user?.dates?.lastConnectionAt;
      const lastActiveTime = lastActiveValue
        ? new Date(lastActiveValue).getTime()
        : Number.NaN;
      const liveIsActive =
        Number.isFinite(lastActiveTime) &&
        lastActiveTime <= timestamp &&
        timestamp - lastActiveTime <= 3 * 24 * 60 * 60 * 1000;
      const liveLastActive = Number.isFinite(lastActiveTime)
        ? new Date(lastActiveTime).toISOString()
        : null;
      const savedTarget = existingToday?.donationTargetSnapshot;
      const level = Number(savedTarget?.level ?? savedLevel);
      const prestigeLevel = Number(
        savedTarget?.prestigeLevel ?? savedPrestigeLevel,
      );
      const wealth = Number(savedTarget?.wealth ?? savedWealth);
      const playerMode = savedTarget?.playerMode ?? mode.playerMode;
      const lastActive = savedTarget?.lastActive ?? liveLastActive;
      const isActive = savedTarget?.isActive ?? liveIsActive;
      const eligible =
        isActive &&
        playerMode === "economy" &&
        (level >= 30 || prestigeLevel > 0) &&
        wealth >= 20000;
      const rate = eligible ? (wealth <= 30000 ? 0.2 : 0.25) : 0;
      const common = {
        calculationVersion: 2,
        rate,
        eligible,
        playerMode,
        level,
        prestigeLevel,
        wealth,
        lastActive,
        isActive,
        capturedAt,
      };

      try {
        const calculation = await calculatePlayerCompanyRevenue(
          userId,
          undefined,
          true,
          user,
        );
        if (
          !Number.isFinite(calculation.totalDailyRevenue) ||
          !Number.isFinite(calculation.totalAutoIncome) ||
          !Number.isFinite(calculation.totalWorkerIncome)
        ) {
          throw new Error("Şirket gelirleri doğrulanamadı");
        }
        const estimateError = calculation.companies.find(
          (company) => company.isActive && company.workerEstimateError,
        )?.workerEstimateError;
        if (estimateError) {
          throw new Error(estimateError);
        }
        return {
          ...common,
          target: eligible
            ? Math.round(calculation.totalDailyRevenue * rate)
            : 0,
          revenue: calculation.totalDailyRevenue,
          autoIncome: calculation.totalAutoIncome,
          workerIncome: calculation.totalWorkerIncome,
          incomeCalculated: true,
          source: "companies" as const,
        };
      } catch (error) {
        console.warn(
          `Could not calculate donation target for ${user?.username || userId}; saving the established level-based fallback:`,
          error,
        );
        return {
          ...common,
          target: eligible ? Math.round(level * (wealth >= 30000 ? 2 : 1.5)) : 0,
          revenue: null,
          autoIncome: null,
          workerIncome: null,
          incomeCalculated: false,
          source: "fallback" as const,
        };
      }
    })();

    donationSnapshotsByUser.set(userId, snapshotPromise);
    return snapshotPromise;
  };

  const previousDate = Object.keys(currentStore).filter((date) => date < dateStr).sort().at(-1);
  const previousSnapshot = previousDate ? currentStore[previousDate] : undefined;
  if (!currentStore[dateStr]) {
    currentStore[dateStr] = {
      date: dateStr,
      timestamp,
      iso: now.toISOString(),
      players: {},
      armies: {},
    };
  }

  phaseStartedAt = Date.now();
  const armySnapshots = await mapWithConcurrency(
    PRESET_MILITARY_UNITS,
    4,
    async (mu) => {
      try {
        const muUrl = `https://api2.warera.io/trpc/mu.getById?input=${encodeURIComponent(JSON.stringify({ muId: mu.id }))}`;
        const muRes = await fetchWarEra(muUrl);
        if (!muRes.ok) throw new Error(`Army request failed (${muRes.status})`);
        const muJson = await muRes.json();
        const muData = muJson?.result?.data?.json || muJson?.result?.data;
        if (!muData) throw new Error("Army response is empty");
        const memberIds: string[] = Array.from(new Set<string>(
          Array.isArray(muData.members) ? muData.members : [],
        ));
        return {
          id: mu.id,
          name: mu.name,
          memberIds,
        };
      } catch (error) {
        console.error(`Error reading tracked MU ${mu.name}:`, error);
        return null;
      }
    },
  );

  const validArmySnapshots = armySnapshots.filter(
    (army): army is NonNullable<typeof army> => army !== null,
  );
  const trackedArmyMembershipMs = Date.now() - phaseStartedAt;
  const currentArmyIdsByUser = new Map<string, string[]>();
  for (const army of validArmySnapshots) {
    for (const userId of army.memberIds) {
      const armyIds = currentArmyIdsByUser.get(userId) || [];
      armyIds.push(army.id);
      currentArmyIdsByUser.set(userId, armyIds);
    }
  }

  const cutoffDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul" })
    .format(now.getTime() - 29 * 24 * 60 * 60 * 1000);
  const recentlyTrackedUserIds = new Set<string>(currentArmyIdsByUser.keys());
  for (const [snapshotDate, snapshot] of Object.entries(currentStore)) {
    if (snapshotDate < cutoffDate || snapshotDate > dateStr) continue;
    for (const army of PRESET_MILITARY_UNITS) {
      getSnapshotArmyMemberIds(snapshot, army.id).forEach((userId) =>
        recentlyTrackedUserIds.add(userId),
      );
    }
  }
  for (const [userId, balance] of latestDonationBalances) {
    if (balance.balance !== 0) recentlyTrackedUserIds.add(userId);
  }

  const usersWithPriorTargets = new Set<string>();
  const bootstrapStartDate = previousGameWeekStart(completedGameDate);
  if (captureDonationTargets) {
    for (const [snapshotDate, snapshot] of Object.entries(currentStore)) {
      const snapshotGameDate = getSnapshotGameDate(snapshotDate, snapshot);
      if (snapshotGameDate < bootstrapStartDate || snapshotGameDate > completedGameDate) continue;
      for (const [userId, player] of Object.entries(getSnapshotPlayers(snapshot))) {
        if (Number((player as any)?.donationTargetSnapshot?.target) > 0) {
          usersWithPriorTargets.add(userId);
        }
      }
    }
  }

  const userIds = Array.from(recentlyTrackedUserIds);
  const userChunks: string[][] = [];
  for (let i = 0; i < userIds.length; i += 10) {
    userChunks.push(userIds.slice(i, i + 10));
  }
  phaseStartedAt = Date.now();
  const profileBatches = await mapWithConcurrency(userChunks, 4, async (chunk) => {
    try {
      const endpoints = chunk.map(() => "user.getUserById").join(",");
      const batchInput: Record<string, { userId: string }> = {};
      chunk.forEach((userId, index) => {
        batchInput[String(index)] = { userId };
      });
      const batchUrl = `https://api2.warera.io/trpc/${endpoints}?batch=1&input=${encodeURIComponent(JSON.stringify(batchInput))}`;
      const response = await fetchWarEra(batchUrl);
      if (!response.ok) throw new Error(`User batch request failed (${response.status})`);
      const payload = await response.json();
      if (!Array.isArray(payload)) throw new Error("User batch response is invalid");
      return payload
        .map((item: any) => item?.result?.data?.json || item?.result?.data)
        .filter((user: any) => (user?._id || user?.id) && recentlyTrackedUserIds.has(user._id || user.id));
    } catch (error) {
      console.warn("Could not fetch a batch of tracked player profiles:", error);
      return [];
    }
  });

  const usersById = new Map<string, any>();
  for (const user of profileBatches.flat()) {
    usersById.set(user._id || user.id, user);
  }

  const balanceStartDatesByUser = new Map<string, string>();
  if (captureDonationTargets) {
    for (const userId of userIds) {
      const previousBalance = latestDonationBalances.get(userId);
      if (
        !usersWithPriorTargets.has(userId) &&
        (!previousBalance || previousBalance.balance === 0)
      ) continue;

      const currentPlayer = getSnapshotPlayer(currentStore[dateStr], userId);
      if (currentPlayer?.donationBalanceDate === completedGameDate) continue;

      const startDate = previousBalance
        ? shiftGameDate(previousBalance.date, 1)
        : bootstrapStartDate;
      if (startDate <= completedGameDate) balanceStartDatesByUser.set(userId, startDate);
    }
  }
  const donationPaymentsPromise = captureDonationTargets
    ? fetchCountryDonationsByDate(balanceStartDatesByUser, completedGameDate)
    : Promise.resolve({
        paymentsByUserDate: new Map<string, Map<string, number>>(),
        completeUserIds: new Set<string>(),
      durationMs: 0,
    });

  const previousPlayers = new Map<string, any>();
  for (const userId of userIds) {
    const previousPlayer = latestDonationBalances.get(userId)?.player ||
      getSnapshotPlayer(previousSnapshot, userId);
    if (previousPlayer) previousPlayers.set(userId, previousPlayer);
  }

  const playerEntries = await mapWithConcurrency(
    Array.from(usersById.entries()),
    Math.min(12, Math.max(2, getWarEraTokens().length * 2)),
    async ([userId, user]) => {
      const existingToday = getSnapshotPlayer(currentStore[dateStr], userId);
      const previousPlayer = previousPlayers.get(userId);
      const liveMode = calculatePlayerSkillMode(user);
      const existingTarget = existingToday?.donationTargetSnapshot;
      const mode = captureDonationTargets
        ? existingTarget
          ? {
              isEconomy: existingTarget.playerMode === "economy",
              playerMode: existingTarget.playerMode,
              ecoSkillPoints: liveMode.ecoSkillPoints,
              totalSkillPoints: liveMode.totalSkillPoints,
            }
          : liveMode
        : existingToday?.playerMode
          ? {
              isEconomy: existingToday.isEconomy ?? existingToday.playerMode === "economy",
              playerMode: existingToday.playerMode,
              ecoSkillPoints: existingToday.ecoSkillPoints ?? liveMode.ecoSkillPoints,
              totalSkillPoints: existingToday.totalSkillPoints ?? liveMode.totalSkillPoints,
            }
          : liveMode;
      const isCurrentTrackedPlayer = currentArmyIdsByUser.has(userId);
      const donationTargetSnapshot = captureDonationTargets && isCurrentTrackedPlayer
        ? existingTarget?.incomeCalculated &&
          existingTarget?.calculationVersion === 2
            ? existingTarget
            : await getDonationTargetSnapshot(user, existingToday)
        : undefined;
      const weeklyDamage = Number(user.rankings?.weeklyUserDamages?.value || 0);

      return [userId, {
        username: user.username || existingToday?.username || previousPlayer?.username || "Bilinmeyen Asker",
        weeklyDamage,
        wealth: Number(user.rankings?.userWealth?.value ?? user.wealth ?? 0),
        dailyDamage: previousPlayer
          ? calculateDailyDamageFromSnapshot(
              weeklyDamage,
              Number(previousPlayer.weeklyDamage || 0),
            )
          : undefined,
        playerMode: mode.playerMode,
        isEconomy: mode.isEconomy,
        ecoSkillPoints: mode.ecoSkillPoints,
        totalSkillPoints: mode.totalSkillPoints,
        armyIds: currentArmyIdsByUser.get(userId) || [],
        ...(donationTargetSnapshot ? { donationTargetSnapshot } : {}),
      }] as const;
    },
  );
  const playerProfilesMs = Date.now() - phaseStartedAt;
  const xpCapture = await xpCapturePromise;
  const weeklyDamageRanking = await weeklyDamageRankingPromise;
  const donationPayments = await donationPaymentsPromise;

  const players: NonNullable<DailySnapshotRecord["players"]> = {
    ...currentStore[dateStr].players,
  };
  for (const [userId, player] of playerEntries) players[userId] = player;
  for (const [userId, balance] of latestDonationBalances) {
    const player = players[userId] || { ...balance.player, armyIds: [] };
    if (String(player.donationBalanceDate || "") < balance.date) {
      players[userId] = {
        ...player,
        donationBalance: balance.balance,
        donationBalanceDate: balance.date,
      };
    }
  }

  const targetsByUserDate = new Map<string, Map<string, any>>();
  if (captureDonationTargets) {
    for (const [snapshotDate, snapshot] of Object.entries(currentStore)) {
      const snapshotGameDate = getSnapshotGameDate(snapshotDate, snapshot);
      for (const [userId, player] of Object.entries(getSnapshotPlayers(snapshot))) {
        const target = (player as any)?.donationTargetSnapshot;
        if (!target || !Number.isFinite(Number(target.target))) continue;
        const targets = targetsByUserDate.get(userId) || new Map<string, any>();
        targets.set(snapshotGameDate, target);
        targetsByUserDate.set(userId, targets);
      }
    }
    for (const [userId, player] of playerEntries) {
      const target = player.donationTargetSnapshot;
      if (!target) continue;
      const targets = targetsByUserDate.get(userId) || new Map<string, any>();
      targets.set(gameDate, target);
      targetsByUserDate.set(userId, targets);
    }
  }

  for (const [userId, startDate] of balanceStartDatesByUser) {
    if (!donationPayments.completeUserIds.has(userId)) continue;
    if (
      currentArmyIdsByUser.has(userId) &&
      !targetsByUserDate.get(userId)?.has(gameDate)
    ) {
      console.warn(
        `Could not update donation balance for ${userId}; today's target snapshot is unavailable.`,
      );
      continue;
    }
    const previousBalance = latestDonationBalances.get(userId);
    let balance = previousBalance?.balance || 0;
    const userTargets = targetsByUserDate.get(userId);
    const userPayments = donationPayments.paymentsByUserDate.get(userId);
    for (let date = startDate; date <= completedGameDate; date = shiftGameDate(date, 1)) {
      const target = Number(userTargets?.get(date)?.target || 0);
      const payment = userPayments?.get(date) || 0;
      balance += payment - target;
    }
    const player = players[userId];
    if (player) {
      players[userId] = {
        ...player,
        donationBalance: balance,
        donationBalanceDate: completedGameDate,
      };
    } else {
      console.warn(
        `Could not persist donation balance for ${userId}; the player snapshot is unavailable.`,
      );
    }
  }

  for (const [userId, player] of Object.entries(players)) {
    if (recentlyTrackedUserIds.has(userId)) {
      player.armyIds = currentArmyIdsByUser.get(userId) || [];
    } else {
      delete players[userId];
    }
  }
  if (!captureDonationTargets) {
    for (const player of Object.values(players)) {
      delete player.donationBalance;
      delete player.donationBalanceDate;
      delete player.donationTargetSnapshot;
    }
  }
  currentStore[dateStr].players = players;
  currentStore[dateStr].xpPlayers = {
    ...(currentStore[dateStr].xpPlayers || {}),
    ...xpCapture.players,
  };
  currentStore[dateStr].xpTracking = {
    complete: xpCapture.complete,
    trackedPlayers: xpCapture.trackedPlayers,
    failedProfiles: xpCapture.failedProfiles,
    countries: xpCapture.countries,
    ...(xpCapture.error ? { error: xpCapture.error } : {}),
  };
  if (weeklyDamageRanking) currentStore[dateStr].weeklyDamageRanking = weeklyDamageRanking;
  currentStore[dateStr].armies = {};

  for (const army of validArmySnapshots) {
    const armyWeeklyDamage = army.memberIds.reduce(
      (total, userId) => total + Number(players[userId]?.weeklyDamage || 0),
      0,
    );
    currentStore[dateStr].armies[army.id] = {
      name: army.name,
      muId: army.id,
      armyTotalWeeklyDamage: armyWeeklyDamage,
      memberCount: army.memberIds.length,
      memberIds: army.memberIds,
      members: {},
    };
  }

  const currentDamageSnapshot = calculateAllArmiesDailyDamage(
    dateStr,
    currentStore[dateStr],
    previousDate || null,
    previousSnapshot,
    PRESET_MILITARY_UNITS.map((army) => army.id),
    new Set(usersById.keys()),
  );
  currentStore[dateStr].allArmiesDailyDamage = {
    totalDamage: currentDamageSnapshot.totalDamage,
    trackedArmyCount: currentDamageSnapshot.trackedArmyCount,
    expectedArmyCount: currentDamageSnapshot.expectedArmyCount,
    isComplete: currentDamageSnapshot.isComplete,
    capturedAt: currentDamageSnapshot.capturedAt,
  };

  const retainedDates = Object.keys(currentStore).sort().slice(-30);
  currentStore = Object.fromEntries(retainedDates.map((date) => [date, currentStore[date]]));

  phaseStartedAt = Date.now();
  // 1. Write to local file/memory
  writeSnapshotsToDisk(currentStore);

  // 2. Persist to Supabase Database
  let supabaseSaved = false;
  try {
    supabaseSaved = await saveSnapshotToSupabase(currentStore[dateStr]);
  } catch (err) {
    console.warn("Could not persist snapshot to Supabase:", err);
  }
  const allArmiesDamageHistorySaved = await saveAllArmiesDailyDamageHistory(
    getAllArmiesDailyDamageHistoryRecords(
      currentStore,
      PRESET_MILITARY_UNITS.map((army) => army.id),
    ),
  );
  if (!allArmiesDamageHistorySaved) {
    console.warn("All-armies daily damage history was not persisted.");
  }

  const timingMs = {
    loadSnapshots: loadSnapshotsMs,
    trackedArmyMembership: trackedArmyMembershipMs,
    playerProfiles: playerProfilesMs,
    persistSnapshot: Date.now() - phaseStartedAt,
    total: Date.now() - startedAt,
  };
  console.info("[Daily snapshot timing]", JSON.stringify({
    date: dateStr,
    ...timingMs,
    trackedArmies: validArmySnapshots.length,
    trackedPlayers: userIds.length,
    xpTrackedPlayers: Object.keys(currentStore[dateStr].xpPlayers || {}).length,
    xpTrackingComplete: xpCapture.complete,
    weeklyDamageRankingPlayers: weeklyDamageRanking?.players.length || 0,
    weeklyDamageRankingComplete: weeklyDamageRanking?.complete ?? null,
  }));

  return {
    ...currentStore[dateStr],
    supabaseSaved,
    allArmiesDamageHistorySaved,
    supabaseConnected: isSupabaseConnected(),
    timingMs,
  };
}
