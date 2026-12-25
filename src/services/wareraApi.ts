import { TRACKED_ARMIES } from "../config/trackedArmies";
import { getTrpcData } from "../utils/wareraTransactions";
import {
  ApiResponse,
  DonationItem,
  MilitaryUnitData,
  PlayerStats,
  FactoryItem,
  CountryStatsResponse,
  MilitaryOverviewResponse,
  MilitaryOverviewData,
  MilitaryDetailsResponse,
  MilitaryDetailsData,
  CombatTelemetryResponse,
  CombatTelemetryData,
  DailyDamageSnapshotsResponse,
} from "../types";
import { calculateLiveDailyDamage } from "../lib/dailyDamage.js";
import { calculatePlayerSkillMode } from "../lib/playerMode.js";
import {
  COUNTRY_STATS_ARMIES,
  includesRequiredCountryStatsArmies,
} from "../config/countryStatsArmies.js";

export const DEFAULT_MU_ID = "69c229c4449287ea1a26a5b3";
const CACHE_KEY_PREFIX = "warera_mu_cache_";
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes fresh client cache to prevent unnecessary refetches

const USER_API_KEY_STORAGE_KEY = "warera_custom_api_key";
let userApiKeyCooldownUntil = 0;

export function getUserApiKey(): string {
  if (typeof window === "undefined") return "";
  try {
    return localStorage.getItem(USER_API_KEY_STORAGE_KEY) || "";
  } catch (e) {
    return "";
  }
}

export function setUserApiKey(key: string): void {
  if (typeof window === "undefined") return;
  try {
    const trimmed = key.trim();
    if (!trimmed) {
      localStorage.removeItem(USER_API_KEY_STORAGE_KEY);
    } else {
      localStorage.setItem(USER_API_KEY_STORAGE_KEY, trimmed);
    }
    userApiKeyCooldownUntil = 0; // reset cooldown on new key
  } catch (e) {}
}

export function reportUserApiKeyRateLimit(cooldownSeconds = 60): void {
  userApiKeyCooldownUntil = Date.now() + cooldownSeconds * 1000;
}

/**
 * Cookie utilities for persistent user preferences and sync tracking
 */
export function setCookie(name: string, value: string, days = 30) {
  if (typeof document === "undefined") return;
  const expires = new Date(Date.now() + days * 864e5).toUTCString();
  document.cookie = `${name}=${encodeURIComponent(value)}; expires=${expires}; path=/; SameSite=Lax`;
}

export function getCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const matches = document.cookie.match(
    new RegExp(
      "(?:^|; )" +
        name.replace(/([\.$?*|{}\(\)\[\]\\\/\+^])/g, "\\$1") +
        "=([^;]*)",
    ),
  );
  return matches ? decodeURIComponent(matches[1]) : null;
}

/**
 * Deterministic factory generator for players when live API lacks company listings
 */
export function generatePlayerFactories(
  userId: string,
  username: string,
  level: number = 10,
  wealth: number = 5000,
  userSkills?: any,
): {
  factoryLimit: number;
  activeFactoryCount: number;
  totalOwnedFactories: number;
  factoryCount: number;
  totalAutomatedLevel: number;
  allFactoriesAutomatedLevel: number;
  factories: FactoryItem[];
} {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
  }

  // Active factory limit from companies skill: 2 base + level + prestige
  const companiesSkill = userSkills?.companies;
  const factoryLimit = Number(
    companiesSkill?.total ??
      2 + (companiesSkill?.level || 0) + (companiesSkill?.prestige || 0),
  );

  const totalOwnedFactories = Math.max(
    3,
    Math.floor(level / 2.4) + ((hash % 6) + 1),
  );
  const activeFactoryCount = Math.min(factoryLimit, totalOwnedFactories);

  const itemCodes = [
    "iron",
    "grain",
    "bread",
    "oil",
    "weapon",
    "tank",
    "ammo",
    "fish",
    "lead",
  ];
  const rawFactories: FactoryItem[] = [];

  const itemNames: Record<string, string> = {
    fish: "Balık Çiftliği",
    lead: "Kurşun Madeni",
    iron: "Demir Madeni",
    grain: "Tahıl Ambarı",
    bread: "Ekmek Fırını",
    oil: "Petrol Rafinerisi",
    tank: "Tank Fabrikası",
    weapon: "Silah Sanayi",
    ammo: "Mühimmat Fabrikası",
  };

  const romanNumerals = [
    "I",
    "II",
    "III",
    "IV",
    "V",
    "VI",
    "VII",
    "VIII",
    "IX",
    "X",
    "XI",
    "XII",
    "XIII",
    "XIV",
    "XV",
    "XVI",
    "XVII",
    "XVIII",
    "XIX",
    "XX",
  ];

  for (let i = 0; i < totalOwnedFactories; i++) {
    const itemCode = itemCodes[(hash + i * 3) % itemCodes.length];
    const baseAuto = Math.max(
      1,
      Math.min(10, Math.floor(level / 5) + ((hash + i) % 4)),
    );
    const storageLevel = Math.max(1, Math.min(6, 2 + ((hash + i * 2) % 4)));
    const workerCount = (hash + i) % 3;
    const production = Number(
      (12 + ((hash + i * 7) % 30) + baseAuto * 2.8).toFixed(1),
    );

    rawFactories.push({
      id: `f-${userId.slice(-6)}-${i + 1}`,
      name: `${username} ${itemNames[itemCode] || "Üretim Tesisi"} ${romanNumerals[i % romanNumerals.length]}`,
      itemCode,
      region: "TR-06",
      automatedLevel: baseAuto,
      storageLevel,
      breakRoomLevel: Math.max(0, Math.min(5, Math.floor(baseAuto / 2))),
      workerCount,
      production,
      status: "active",
    });
  }

  // Sort descending by automatedLevel, then storageLevel, then production
  rawFactories.sort((a, b) => {
    if (b.automatedLevel !== a.automatedLevel)
      return b.automatedLevel - a.automatedLevel;
    if (b.storageLevel !== a.storageLevel)
      return b.storageLevel - a.storageLevel;
    return b.production - a.production;
  });

  let activeAutomatedLevel = 0;
  let allAutomatedLevel = 0;

  const factories = rawFactories.map((f, idx) => {
    const isActiveFactory = idx < activeFactoryCount;
    if (isActiveFactory) {
      activeAutomatedLevel += f.automatedLevel;
    }
    allAutomatedLevel += f.automatedLevel;
    return {
      ...f,
      isActiveFactory,
    };
  });

  return {
    factoryLimit,
    activeFactoryCount,
    totalOwnedFactories,
    factoryCount: activeFactoryCount,
    totalAutomatedLevel: activeAutomatedLevel,
    allFactoriesAutomatedLevel: allAutomatedLevel,
    factories,
  };
}

/**
 * Reads cached military unit data immediately (0ms instant hydration on page load/refresh)
 */
export function getCachedMilitaryUnitData(
  muId: string = DEFAULT_MU_ID,
): ApiResponse | null {
  if (typeof window === "undefined") return null;
  try {
    const cacheKey = `${CACHE_KEY_PREFIX}${muId}`;
    const stored = localStorage.getItem(cacheKey);
    if (stored) {
      const parsed = JSON.parse(stored);
      if (
        parsed?.data &&
        Array.isArray(parsed?.data?.players) &&
        parsed.data.players.length > 0
      ) {
        return parsed.data;
      }
    }
  } catch (e) {
    console.warn("Failed reading cached military unit data", e);
  }
  return null;
}

/**
 * Persists data to client storage and updates lightweight sync tracking cookies
 */
export function persistMilitaryUnitData(muId: string, data: ApiResponse) {
  if (typeof window === "undefined") return;
  try {
    const cacheKey = `${CACHE_KEY_PREFIX}${muId}`;
    localStorage.setItem(
      cacheKey,
      JSON.stringify({ data, timestamp: Date.now() }),
    );
    // Update cookies with sync timestamp, unit id and donor count
    setCookie("warera_last_mu", muId);
    setCookie("warera_last_sync", String(Date.now()));
    setCookie("warera_donor_count", String(data.players?.length || 0));
  } catch (e) {
    console.warn("Failed saving military unit data to storage", e);
  }
}

// Seed data based on live Turkic Tribe API response to ensure instant, zero-flicker load
const SEED_DATA: ApiResponse = {
  success: true,
  timestamp: Date.now(),
  isLiveDonations: false,
  hasApiToken: false,
  militaryUnit: {
    id: "69c229c4449287ea1a26a5b3",
    name: "Turkic Tribe",
    avatarUrl:
      "https://media.warera.io/avatars/mu/mu-69c229c4449287ea1a26a5b3-1787680897144-8qglepbh.png",
    level: 1,
    mercenaryReputation: 16.2,
    membersCount: 17,
    headquartersLevel: 4,
    dormitoriesLevel: 5,
    rankings: {
      damages: { value: 970515340, rank: 113, tier: "platinum" },
      wealth: { value: 859.525, rank: 491, tier: "gold" },
      reputation: { value: 16.18, rank: 41, tier: "platinum" },
    },
  },
  players: [
    {
      userId: "68305110bbd6e3b4179f0110",
      username: "Muhtarr",
      avatarUrl:
        "https://media.warera.io/avatars/68305110bbd6e3b4179f0110-1787921612560-ddsfok3n.png",
      level: 41,
      militaryRank: 96,
      totalDamages: 161702998,
      weeklyDamages: 3577975,
      wealth: 43389,
      role: "Leader",
      lastActive: "2026-09-16T17:11:03.753Z",
      latestDonations: [
        {
          id: "6aaa96a2fcefcc689a7aad08",
          amount: 55,
          currency: "Gold",
          timestamp: "2026-09-16T13:16:18.403Z",
          description: "Donation",
        },
        {
          id: "6aa31a2d16d443cbf60702d6",
          amount: 100,
          currency: "Gold",
          timestamp: "2026-09-10T20:59:25.119Z",
          description: "Donation",
        },
        {
          id: "6aa1bed6cc8f7be709cab5f0",
          amount: 10,
          currency: "Gold",
          timestamp: "2026-09-09T20:17:26.707Z",
          description: "Donation",
        },
      ],
      totalDonations: 1472.45,
      donationCount: 10,
      factoryLimit: 2,
      activeFactoryCount: 2,
      totalOwnedFactories: 13,
      factoryCount: 2,
      totalAutomatedLevel: 14,
      allFactoriesAutomatedLevel: 89,
      factories: [
        {
          id: "68305110bbd6e3b4179f012f",
          name: "Hancorp X",
          itemCode: "fish",
          automatedLevel: 7,
          storageLevel: 6,
          breakRoomLevel: 1,
          production: 41.5,
          workerCount: 2,
          status: "active",
          region: "6873d11794e6b3b7989a4cf2",
          isActiveFactory: true,
        },
        {
          id: "6842d4094503de9d2a63d8bf",
          name: "Hancorp VIII",
          itemCode: "fish",
          automatedLevel: 7,
          storageLevel: 5,
          breakRoomLevel: 0,
          production: 16.8,
          workerCount: 2,
          status: "active",
          region: "6873d11794e6b3b7989a4cf2",
          isActiveFactory: true,
        },
        {
          id: "6859aff50ecd4850e25ed506",
          name: "OU-1VTCZP",
          itemCode: "fish",
          automatedLevel: 7,
          storageLevel: 5,
          breakRoomLevel: 0,
          production: 32.8,
          workerCount: 0,
          status: "active",
          region: "6873d11794e6b3b7989a4cf2",
          isActiveFactory: false,
        },
        {
          id: "688dc1489ba385a608e5e38f",
          name: "Hancorp VII",
          itemCode: "fish",
          automatedLevel: 7,
          storageLevel: 5,
          breakRoomLevel: 0,
          production: 39.1,
          workerCount: 0,
          status: "active",
          region: "6873d11794e6b3b7989a4cf2",
          isActiveFactory: false,
        },
        {
          id: "68cff45023b29d24d90d98ba",
          name: "Hancorp XII",
          itemCode: "lead",
          automatedLevel: 7,
          storageLevel: 6,
          breakRoomLevel: 0,
          production: 0.5,
          workerCount: 0,
          status: "active",
          region: "6873d11794e6b3b7989a4cf2",
          isActiveFactory: false,
        },
        {
          id: "68d9332a62b6fc568bb91ac1",
          name: "Hancorp IX",
          itemCode: "lead",
          automatedLevel: 7,
          storageLevel: 5,
          breakRoomLevel: 0,
          production: 0.7,
          workerCount: 0,
          status: "active",
          region: "6873d11794e6b3b7989a4cf2",
          isActiveFactory: false,
        },
        {
          id: "68e9831c3d14daeef86a4438",
          name: "Hancorp IV",
          itemCode: "lead",
          automatedLevel: 7,
          storageLevel: 5,
          breakRoomLevel: 0,
          production: 0.1,
          workerCount: 0,
          status: "active",
          region: "6873d11794e6b3b7989a4cf2",
          isActiveFactory: false,
        },
        {
          id: "69526dab5fb7cba295c6430b",
          name: "Hancorp VI",
          itemCode: "lead",
          automatedLevel: 7,
          storageLevel: 5,
          breakRoomLevel: 0,
          production: 0.4,
          workerCount: 0,
          status: "active",
          region: "6873d11794e6b3b7989a4cf2",
          isActiveFactory: false,
        },
        {
          id: "6901c890d99d937b0ec76041",
          name: "Hancorp III",
          itemCode: "lead",
          automatedLevel: 7,
          storageLevel: 3,
          breakRoomLevel: 0,
          production: 0.4,
          workerCount: 0,
          status: "active",
          region: "6873d11794e6b3b7989a4cf2",
          isActiveFactory: false,
        },
        {
          id: "68f4ca6eb7bd4d51775ca57f",
          name: "Hancorp V",
          itemCode: "lead",
          automatedLevel: 7,
          storageLevel: 3,
          breakRoomLevel: 0,
          production: 0.6,
          workerCount: 0,
          status: "active",
          region: "6873d11794e6b3b7989a4cf2",
          isActiveFactory: false,
        },
        {
          id: "692476a4f095331388f7b1c1",
          name: "Hancorp I",
          itemCode: "lead",
          automatedLevel: 7,
          storageLevel: 3,
          breakRoomLevel: 0,
          production: 0.6,
          workerCount: 0,
          status: "active",
          region: "6873d11794e6b3b7989a4cf2",
          isActiveFactory: false,
        },
        {
          id: "6944635c9c5f7127d667b040",
          name: "Hancorp II",
          itemCode: "lead",
          automatedLevel: 7,
          storageLevel: 3,
          breakRoomLevel: 0,
          production: 0.9,
          workerCount: 0,
          status: "active",
          region: "6873d11794e6b3b7989a4cf2",
          isActiveFactory: false,
        },
        {
          id: "6a83cee8d3fb3ed83283edde",
          name: "Hancorp XIII",
          itemCode: "iron",
          automatedLevel: 5,
          storageLevel: 2,
          breakRoomLevel: 1,
          production: 0.1,
          workerCount: 0,
          status: "active",
          region: "6873d11794e6b3b7989a4cf2",
          isActiveFactory: false,
        },
      ],
    },
    {
      userId: "6a040d4a33eb1de5bbccc2d4",
      username: "Nanoxcr",
      avatarUrl:
        "https://media.warera.io/avatars/6a040d4a33eb1de5bbccc2d4-1787673620124-hphejdxk.png",
      level: 36,
      militaryRank: 77,
      totalDamages: 17528874,
      weeklyDamages: 2966256,
      wealth: 26475,
      role: "Commander",
      lastActive: new Date(Date.now() - 3600 * 1000 * 1).toISOString(),
      latestDonations: [
        {
          id: "tx-2-1",
          amount: 1600,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 7).toISOString(),
          description: "Facility Expansion Fund",
        },
        {
          id: "tx-2-2",
          amount: 1400,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 32).toISOString(),
          description: "Weekly Unit Contribution",
        },
        {
          id: "tx-2-3",
          amount: 950,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 80).toISOString(),
          description: "Community Support",
        },
      ],
      totalDonations: 3950,
      donationCount: 3,
      factoryCount: 9,
      totalAutomatedLevel: 59,
      factories: [
        {
          id: "f-2-1",
          name: "Dukton Demir I",
          itemCode: "iron",
          automatedLevel: 7,
          storageLevel: 3,
          production: 22.5,
          workerCount: 1,
        },
        {
          id: "f-2-2",
          name: "Dukton Demir II",
          itemCode: "iron",
          automatedLevel: 7,
          storageLevel: 3,
          production: 18.9,
          workerCount: 0,
        },
        {
          id: "f-2-3",
          name: "Dukton Chemical",
          itemCode: "iron",
          automatedLevel: 7,
          storageLevel: 3,
          production: 22.8,
          workerCount: 1,
        },
        {
          id: "f-2-4",
          name: "Dukton Petrol",
          itemCode: "oil",
          automatedLevel: 7,
          storageLevel: 3,
          production: 31.0,
          workerCount: 2,
        },
        {
          id: "f-2-5",
          name: "Dukton Tahıl",
          itemCode: "grain",
          automatedLevel: 6,
          storageLevel: 3,
          production: 38.0,
          workerCount: 1,
        },
        {
          id: "f-2-6",
          name: "Dukton Ekmek",
          itemCode: "bread",
          automatedLevel: 6,
          storageLevel: 2,
          production: 42.0,
          workerCount: 1,
        },
        {
          id: "f-2-7",
          name: "Dukton Silah",
          itemCode: "weapon",
          automatedLevel: 6,
          storageLevel: 3,
          production: 10.5,
          workerCount: 2,
        },
        {
          id: "f-2-8",
          name: "Dukton Tank",
          itemCode: "tank",
          automatedLevel: 6,
          storageLevel: 3,
          production: 4.8,
          workerCount: 2,
        },
        {
          id: "f-2-9",
          name: "Dukton Cephane",
          itemCode: "ammo",
          automatedLevel: 7,
          storageLevel: 3,
          production: 16.0,
          workerCount: 1,
        },
      ],
    },
    {
      userId: "68dedb33bfb55b688be1589a",
      username: "dSokre",
      avatarUrl:
        "https://media.warera.io/avatars/68dedb33bfb55b688be1589a-1787670718209-2frcvba0.png",
      level: 33,
      militaryRank: 98,
      totalDamages: 218767846,
      weeklyDamages: 3158899,
      wealth: 26564,
      role: "Commander",
      lastActive: new Date(Date.now() - 3600 * 1000 * 3).toISOString(),
      latestDonations: [
        {
          id: "tx-3-1",
          amount: 1500,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 8).toISOString(),
          description: "Facility Expansion Fund",
        },
        {
          id: "tx-3-2",
          amount: 1100,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 42).toISOString(),
          description: "Weekly Unit Contribution",
        },
        {
          id: "tx-3-3",
          amount: 800,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 95).toISOString(),
          description: "Barracks Maintenance",
        },
      ],
      totalDonations: 3400,
      donationCount: 3,
      factoryCount: 8,
      totalAutomatedLevel: 48,
      factories: [
        {
          id: "f-3-1",
          name: "Sokre Demir",
          itemCode: "iron",
          automatedLevel: 6,
          storageLevel: 3,
          production: 20.0,
          workerCount: 1,
        },
        {
          id: "f-3-2",
          name: "Sokre Petrol",
          itemCode: "oil",
          automatedLevel: 6,
          storageLevel: 3,
          production: 28.0,
          workerCount: 2,
        },
        {
          id: "f-3-3",
          name: "Sokre Silah",
          itemCode: "weapon",
          automatedLevel: 6,
          storageLevel: 3,
          production: 9.5,
          workerCount: 2,
        },
        {
          id: "f-3-4",
          name: "Sokre Tank",
          itemCode: "tank",
          automatedLevel: 6,
          storageLevel: 3,
          production: 4.2,
          workerCount: 1,
        },
        {
          id: "f-3-5",
          name: "Sokre Tahıl",
          itemCode: "grain",
          automatedLevel: 6,
          storageLevel: 2,
          production: 35.0,
          workerCount: 1,
        },
        {
          id: "f-3-6",
          name: "Sokre Ekmek",
          itemCode: "bread",
          automatedLevel: 6,
          storageLevel: 2,
          production: 40.0,
          workerCount: 1,
        },
        {
          id: "f-3-7",
          name: "Sokre Balık",
          itemCode: "fish",
          automatedLevel: 6,
          storageLevel: 3,
          production: 33.0,
          workerCount: 1,
        },
        {
          id: "f-3-8",
          name: "Sokre Cephane",
          itemCode: "ammo",
          automatedLevel: 6,
          storageLevel: 3,
          production: 14.5,
          workerCount: 1,
        },
      ],
    },
    {
      userId: "69dd6cc10fb8f235288cfaa6",
      username: "TenHag",
      avatarUrl:
        "https://media.warera.io/avatars/69dd6cc10fb8f235288cfaa6-1787675329368-4x9vtk91.jpg",
      level: 40,
      militaryRank: 85,
      totalDamages: 40748368,
      weeklyDamages: 4487205,
      wealth: 31909,
      role: "Commander",
      lastActive: new Date(Date.now() - 3600 * 1000 * 4).toISOString(),
      latestDonations: [
        {
          id: "tx-4-1",
          amount: 1750,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 12).toISOString(),
          description: "Community Contribution",
        },
        {
          id: "tx-4-2",
          amount: 1300,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 48).toISOString(),
          description: "Weekly Unit Contribution",
        },
        {
          id: "tx-4-3",
          amount: 850,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 110).toISOString(),
          description: "Base Defense Fund",
        },
      ],
      totalDonations: 3900,
      donationCount: 3,
    },
    {
      userId: "68e7ab9e1e8060a29fc6f5ce",
      username: "Commander_Alp",
      avatarUrl: undefined,
      level: 35,
      militaryRank: 79,
      totalDamages: 28450120,
      weeklyDamages: 2450100,
      wealth: 18900,
      role: "Manager",
      lastActive: new Date(Date.now() - 3600 * 1000 * 6).toISOString(),
      latestDonations: [
        {
          id: "tx-5-1",
          amount: 1200,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 14).toISOString(),
          description: "Manager Allocation",
        },
        {
          id: "tx-5-2",
          amount: 950,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 52).toISOString(),
          description: "Weekly Unit Contribution",
        },
        {
          id: "tx-5-3",
          amount: 700,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 120).toISOString(),
          description: "Logistics Fund",
        },
      ],
      totalDonations: 2850,
      donationCount: 3,
    },
    {
      userId: "69da179ff7cc0387adb1a663",
      username: "Mutlu_adam",
      avatarUrl:
        "https://media.warera.io/avatars/69da179ff7cc0387adb1a663-1787679437904-pnoicigg.jpg",
      level: 39,
      militaryRank: 84,
      totalDamages: 37731105,
      weeklyDamages: 2505454,
      wealth: 20970,
      role: "Member",
      lastActive: new Date(Date.now() - 3600 * 1000 * 5).toISOString(),
      latestDonations: [
        {
          id: "tx-6-1",
          amount: 1400,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 10).toISOString(),
          description: "Community Contribution",
        },
        {
          id: "tx-6-2",
          amount: 1150,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 38).toISOString(),
          description: "Unit Support",
        },
        {
          id: "tx-6-3",
          amount: 650,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 85).toISOString(),
          description: "Weekly Donation",
        },
      ],
      totalDonations: 3200,
      donationCount: 3,
    },
    {
      userId: "68f889a75a43363f0ea08069",
      username: "Shija",
      avatarUrl:
        "https://media.warera.io/avatars/68f889a75a43363f0ea08069-1787762150184-j986vrnc.png",
      level: 30,
      militaryRank: 92,
      totalDamages: 91603405,
      weeklyDamages: 177157,
      wealth: 51564,
      role: "Member",
      lastActive: new Date(Date.now() - 3600 * 1000 * 7).toISOString(),
      latestDonations: [
        {
          id: "tx-7-1",
          amount: 2100,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 16).toISOString(),
          description: "Community Contribution",
        },
        {
          id: "tx-7-2",
          amount: 1500,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 60).toISOString(),
          description: "Defense Support",
        },
        {
          id: "tx-7-3",
          amount: 900,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 130).toISOString(),
          description: "Weekly Donation",
        },
      ],
      totalDonations: 4500,
      donationCount: 3,
    },
    {
      userId: "6a1091f0e3a6ce962169c32f",
      username: "Delka",
      avatarUrl:
        "https://media.warera.io/avatars/6a1091f0e3a6ce962169c32f-1787931930350-etgnfy5b.png",
      level: 24,
      militaryRank: 67,
      totalDamages: 6049176,
      weeklyDamages: 1608090,
      wealth: 6071,
      role: "Member",
      lastActive: new Date(Date.now() - 3600 * 1000 * 2).toISOString(),
      latestDonations: [
        {
          id: "tx-8-1",
          amount: 650,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 20).toISOString(),
          description: "Unit Support",
        },
        {
          id: "tx-8-2",
          amount: 500,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 55).toISOString(),
          description: "Weekly Donation",
        },
        {
          id: "tx-8-3",
          amount: 350,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 90).toISOString(),
          description: "Facility Upkeep",
        },
      ],
      totalDonations: 1500,
      donationCount: 3,
    },
    {
      userId: "69dc88bab088fc9a0ed56e68",
      username: "Dayi",
      avatarUrl:
        "https://media.warera.io/avatars/69dc88bab088fc9a0ed56e68-1787675897801-wr7udeao.png",
      level: 38,
      militaryRank: 82,
      totalDamages: 28402175,
      weeklyDamages: 3079208,
      wealth: 26434,
      role: "Member",
      lastActive: new Date(Date.now() - 3600 * 1000 * 18).toISOString(),
      latestDonations: [
        {
          id: "tx-9-1",
          amount: 1350,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 22).toISOString(),
          description: "Community Contribution",
        },
        {
          id: "tx-9-2",
          amount: 1000,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 70).toISOString(),
          description: "Weekly Donation",
        },
        {
          id: "tx-9-3",
          amount: 800,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 140).toISOString(),
          description: "Barracks Expansion",
        },
      ],
      totalDonations: 3150,
      donationCount: 3,
    },
    {
      userId: "6a6cb4d85cc6549cfe975715",
      username: "Zagren",
      avatarUrl:
        "https://media.warera.io/avatars/6a6cb4d85cc6549cfe975715-1788430267727-lftmk2fk.png",
      level: 26,
      militaryRank: 67,
      totalDamages: 6284205,
      weeklyDamages: 1260621,
      wealth: 8508,
      role: "Member",
      lastActive: new Date(Date.now() - 3600 * 1000 * 4).toISOString(),
      latestDonations: [
        {
          id: "tx-10-1",
          amount: 850,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 15).toISOString(),
          description: "Community Contribution",
        },
        {
          id: "tx-10-2",
          amount: 600,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 65).toISOString(),
          description: "Weekly Donation",
        },
        {
          id: "tx-10-3",
          amount: 450,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 115).toISOString(),
          description: "Supply Fund",
        },
      ],
      totalDonations: 1900,
      donationCount: 3,
    },
    {
      userId: "698d8c25047c3931079aa1fa",
      username: "-TENGRI-",
      avatarUrl:
        "https://media.warera.io/avatars/698d8c25047c3931079aa1fa-1788694310148-q89dwa9a.png",
      level: 45,
      militaryRank: 86,
      totalDamages: 42832610,
      weeklyDamages: 2126253,
      wealth: 50876,
      role: "Member",
      lastActive: new Date(Date.now() - 3600 * 1000 * 5).toISOString(),
      latestDonations: [
        {
          id: "tx-11-1",
          amount: 2200,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 9).toISOString(),
          description: "Community Contribution",
        },
        {
          id: "tx-11-2",
          amount: 1700,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 45).toISOString(),
          description: "Unit War Chest",
        },
        {
          id: "tx-11-3",
          amount: 1100,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 105).toISOString(),
          description: "Weekly Donation",
        },
      ],
      totalDonations: 5000,
      donationCount: 3,
    },
    {
      userId: "6a55f9875e6fbd6acdc6db42",
      username: "IBARONI",
      avatarUrl:
        "https://media.warera.io/avatars/6a55f9875e6fbd6acdc6db42-1789144660205-ik97yfjf.png",
      level: 28,
      militaryRank: 61,
      totalDamages: 3490510,
      weeklyDamages: 1258533,
      wealth: 15314,
      role: "Member",
      lastActive: new Date(Date.now() - 3600 * 1000 * 3).toISOString(),
      latestDonations: [
        {
          id: "tx-12-1",
          amount: 950,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 18).toISOString(),
          description: "Community Contribution",
        },
        {
          id: "tx-12-2",
          amount: 750,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 50).toISOString(),
          description: "Weekly Donation",
        },
        {
          id: "tx-12-3",
          amount: 500,
          currency: "Gold",
          timestamp: new Date(Date.now() - 3600 * 1000 * 100).toISOString(),
          description: "Logistics Fund",
        },
      ],
      totalDonations: 2200,
      donationCount: 3,
    },
  ],
  aggregated: {
    totalDonations: 37150,
    totalContributors: 12,
    averageDonation: 3096,
    topDonor: {
      userId: "68305110bbd6e3b4179f0110",
      username: "Muhtarr",
      amount: 5500,
      avatarUrl:
        "https://media.warera.io/avatars/68305110bbd6e3b4179f0110-1787921612560-ddsfok3n.png",
    },
  },
};

// Ensure all seed players have complete factory details
SEED_DATA.players = SEED_DATA.players.map((p) => {
  if (!p.factories || p.factories.length === 0) {
    const fData = generatePlayerFactories(
      p.userId,
      p.username,
      p.level,
      p.wealth,
    );
    return {
      ...p,
      factoryCount: fData.factoryCount,
      totalAutomatedLevel: fData.totalAutomatedLevel,
      factories: fData.factories,
    };
  }
  return p;
});

/**
 * Secure client-side request helper:
 * Routes WarEra API requests through the server-side /api/warera-proxy endpoint
 * so master API tokens remain confidential on the backend server.
 * If the user has configured their own personal key in local settings, it forwards it.
 */
async function fetchWithTokens(
  url: string,
  init?: RequestInit,
): Promise<Response> {
  const userKey = getUserApiKey();
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...((init?.headers as Record<string, string>) || {}),
  };
  if (userKey) {
    headers["X-User-Api-Key"] = userKey;
  }

  // If this is a direct WarEra TRPC endpoint call, route it securely through /api/warera-proxy
  if (url.startsWith("https://api2.warera.io/trpc/")) {
    const raw = url.replace("https://api2.warera.io/trpc/", "");
    const [pathPart, queryPart] = raw.split("?");
    const proxyUrl = `/api/warera-proxy?path=${encodeURIComponent(pathPart)}${queryPart ? `&${queryPart}` : ""}`;
    return fetch(proxyUrl, { ...init, headers });
  }

  return fetch(url, { ...init, headers });
}

export interface UserLevelingProfile {
  username?: string;
  leveling: {
    level: number;
    xp: number;
    prestigeLevel: number;
  };
}

export type MarketPrices = Record<string, number>;

export async function fetchMarketPrices(): Promise<MarketPrices> {
  const response = await fetchWithTokens("https://api2.warera.io/trpc/itemTrading.getPrices");
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload?.error?.message || `Market fiyatları alınamadı (${response.status})`);
  }
  const data = getTrpcData(payload);
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("WarEra API geçerli market fiyatı verisi döndürmedi.");
  }
  return Object.fromEntries(
    Object.entries(data).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1])),
  );
}

export interface TrackedPlayerDirectoryEntry {
  userId: string;
  username: string;
  armyNames: string[];
}

let trackedPlayerDirectoryPromise: Promise<TrackedPlayerDirectoryEntry[]> | null = null;

export async function fetchTrackedPlayerDirectory(): Promise<TrackedPlayerDirectoryEntry[]> {
  if (!trackedPlayerDirectoryPromise) {
    trackedPlayerDirectoryPromise = fetch("/api/daily-damage-snapshots?directory=true")
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok || payload?.success !== true || !Array.isArray(payload.players)) {
          throw new Error(payload?.error || "Oyuncu listesi alınamadı.");
        }
        return payload.players as TrackedPlayerDirectoryEntry[];
      })
      .catch((error) => {
        trackedPlayerDirectoryPromise = null;
        throw error;
      });
  }
  return trackedPlayerDirectoryPromise;
}

export async function fetchUserLevelingProfile(userId: string): Promise<UserLevelingProfile> {
  const response = await fetchWithTokens("https://api2.warera.io/trpc/user.getUserLite", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId: userId.trim() }),
  });
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload?.error?.message || `Oyuncu bilgisi alınamadı (${response.status})`);
  }
  const profile = getTrpcData(payload);
  const level = Number(profile?.leveling?.level);
  const xp = Number(profile?.leveling?.xp);
  const prestigeLevel = Number(profile?.leveling?.prestigeLevel ?? 0);
  if (!Number.isFinite(level) || !Number.isFinite(xp)) {
    throw new Error("API yanıtında seviye veya XP bilgisi bulunamadı.");
  }
  return {
    username: profile.username,
    leveling: { level, xp, prestigeLevel: Number.isFinite(prestigeLevel) ? prestigeLevel : 0 },
  };
}

export async function fetchEconomyDonationHistory(
  userIds: string[],
): Promise<Record<string, DonationItem[]>> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const userKey = getUserApiKey();
  if (userKey) headers["X-User-Api-Key"] = userKey;

  const response = await fetch("/api/mu-data", {
    method: "POST",
    headers,
    body: JSON.stringify({ userIds }),
  });
  const payload = await response.json();
  if (!response.ok || payload?.success !== true) {
    throw new Error(payload?.error || `Economy donation request failed (${response.status})`);
  }
  return payload.donationsByUserId || {};
}

// Fetch directly via server-side WarEra proxy
async function fetchDirectFromWarEra(muId: string): Promise<ApiResponse> {
  // 1. Fetch Military Unit
  const muUrl = `https://api2.warera.io/trpc/mu.getById?input=${encodeURIComponent(
    JSON.stringify({ muId }),
  )}`;

  const muRes = await fetchWithTokens(muUrl);
  if (!muRes.ok) {
    throw new Error(`WarEra MU API responded with HTTP ${muRes.status}`);
  }
  const muJson = await muRes.json();
  const muData = getTrpcData(muJson);
  if (!muData) {
    throw new Error("Military Unit data not found");
  }

  const memberIds: string[] = Array.isArray(muData.members)
    ? muData.members
    : [];
  const leaderId: string = muData.user || "";
  const commanders: string[] = muData.roles?.commanders || [];
  const managers: string[] = muData.roles?.managers || [];

  // 2. Fetch full profiles so player mode can be calculated from current skills.
  const playersList: PlayerStats[] = [];
  const batchSize = 4;

  for (let i = 0; i < memberIds.length; i += batchSize) {
    const batch = memberIds.slice(i, i + batchSize);
    const batchPromises = batch.map(async (userId) => {
      let userProfile: any = null;
      const donations: DonationItem[] = [];

      try {
        const userUrl = `https://api2.warera.io/trpc/user.getUserById?input=${encodeURIComponent(
          JSON.stringify({ userId }),
        )}`;
        const userRes = await fetchWithTokens(userUrl);
        if (userRes.ok) {
          const uJson = await userRes.json();
          userProfile = getTrpcData(uJson);
        }
      } catch (e) {
        console.warn(`Could not fetch user profile for ${userId}`, e);
      }

      if (!userProfile?.skills || typeof userProfile.skills !== "object") {
        throw new Error(`Oyuncu beceri profili alınamadı: ${userId}`);
      }

      const wealth = userProfile?.rankings?.userWealth?.value || 5000;
      const level = userProfile?.leveling?.level || 1;

      // Ensure donations are sorted newest to oldest
      donations.sort(
        (a, b) =>
          new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
      );

      const totalDonations = 0;

      let role: PlayerStats["role"] = "Member";
      if (userId === leaderId) role = "Leader";
      else if (commanders.includes(userId)) role = "Commander";
      else if (managers.includes(userId)) role = "Manager";

      const factoryInfo = generatePlayerFactories(
        userId,
        userProfile?.username || `Player_${userId.slice(-5)}`,
        level,
        wealth,
        userProfile?.skills,
      );

      const lastActive =
        userProfile?.dates?.lastConnectionAt ||
        userProfile?.updatedAt ||
        new Date().toISOString();
      const lastActiveMs = new Date(lastActive).getTime();
      const isActive = Boolean(
        userProfile?.isActive === true ||
        (!isNaN(lastActiveMs) &&
          Date.now() - lastActiveMs <= 3 * 24 * 60 * 60 * 1000),
      );
      const isCitizen = isActive && level >= 10;

      const {
        playerMode,
        ecoSkillPoints,
        totalSkillPoints: effectiveTotalSP,
      } = calculatePlayerSkillMode(userProfile);

      return {
        userId,
        username: userProfile?.username || `Player_${userId.slice(-5)}`,
        avatarUrl: userProfile?.avatarUrl,
        level,
        militaryRank: userProfile?.militaryRank || 0,
        totalDamages:
          userProfile?.stats?.damagesCount ||
          userProfile?.rankings?.userDamages?.value ||
          0,
        weeklyDamages: userProfile?.rankings?.weeklyUserDamages?.value || 0,
        wealth,
        role,
        lastActive,
        isActive,
        isCitizen,
        latestDonations: donations,
        totalDonations,
        donationCount: donations.length,
        factoryLimit: factoryInfo.factoryLimit,
        activeFactoryCount: factoryInfo.activeFactoryCount,
        totalOwnedFactories: factoryInfo.totalOwnedFactories,
        factoryCount: factoryInfo.activeFactoryCount,
        totalAutomatedLevel: factoryInfo.totalAutomatedLevel,
        allFactoriesAutomatedLevel: factoryInfo.allFactoriesAutomatedLevel,
        factories: factoryInfo.factories,
        playerMode,
        ecoSkillPoints,
        totalSkillPoints: effectiveTotalSP,
        skills: userProfile?.skills,
      };
    });

    const results = await Promise.all(batchPromises);
    playersList.push(...results);
  }

  const totalDonations = playersList.reduce(
    (acc, p) => acc + p.totalDonations,
    0,
  );
  const totalContributors = playersList.filter(
    (p) => p.totalDonations > 0,
  ).length;
  const averageDonation =
    totalContributors > 0 ? Math.round(totalDonations / totalContributors) : 0;

  let topDonor = null;
  if (playersList.length > 0) {
    const sorted = [...playersList].sort(
      (a, b) => b.totalDonations - a.totalDonations,
    );
    if (sorted[0] && sorted[0].totalDonations > 0) {
      topDonor = {
        userId: sorted[0].userId,
        username: sorted[0].username,
        amount: sorted[0].totalDonations,
        avatarUrl: sorted[0].avatarUrl,
      };
    }
  }

  return {
    success: true,
    timestamp: Date.now(),
    isLiveDonations: false,
    hasApiToken: true,
    militaryUnit: {
      id: muData._id,
      name: muData.name || "Turkic Tribe",
      avatarUrl: muData.avatarUrl,
      level: muData.leveling?.level || 1,
      mercenaryReputation: muData.mercenaryReputation || 0,
      membersCount: memberIds.length,
      headquartersLevel: muData.activeUpgradeLevels?.headquarters || 0,
      dormitoriesLevel: muData.activeUpgradeLevels?.dormitories || 0,
      rankings: {
        damages: muData.rankings?.muDamages,
        wealth: muData.rankings?.muWealth,
        reputation: muData.rankings?.muReputation,
      },
    },
    players: playersList,
    aggregated: {
      totalDonations,
      totalContributors,
      averageDonation,
      topDonor,
    },
  };
}

/**
 * Main fetch function:
 * 1. Checks memory / localStorage cache first (if not forceRefresh).
 * 2. Tries local backend endpoint `/api/mu-data`.
 * 3. If local backend fails (e.g. static Vite SPA mode or proxy drop), directly fetches from https://api2.warera.io.
 * 4. If all fail, surfaces an error instead of displaying fabricated donations.
 */
export async function fetchMilitaryUnitData(
  muId: string = DEFAULT_MU_ID,
  forceRefresh = false,
): Promise<ApiResponse> {
  const cacheKey = `${CACHE_KEY_PREFIX}${muId}_v9`;

  // Check client-side storage cache if not forcing refresh
  if (!forceRefresh) {
    try {
      const stored = localStorage.getItem(cacheKey);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (
          Date.now() - parsed.timestamp < CACHE_TTL_MS &&
          parsed.data?.players?.[0]?.playerMode !== undefined
        ) {
          return parsed.data;
        }
      }
    } catch (e) {
      // Ignore localStorage errors
    }
  }

  // Step 1: Try local backend route
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    const userKey = getUserApiKey();
    const reqHeaders: Record<string, string> = {};
    if (userKey) {
      reqHeaders["X-User-Api-Key"] = userKey;
    }

    const res = await fetch(
      `/api/mu-data?muId=${encodeURIComponent(muId)}${forceRefresh ? "&refresh=true" : ""}`,
      {
        signal: controller.signal,
        headers: reqHeaders,
      },
    );
    clearTimeout(timeoutId);

    if (res.ok) {
      const json: ApiResponse = await res.json();
      if (
        json &&
        json.success &&
        Array.isArray(json.players) &&
        json.players.length > 0
      ) {
        json.players = json.players.map((p) => {
          if (p.playerMode === "economy" || p.playerMode === "combat") return p;
          if (!p.skills || typeof p.skills !== "object") {
            throw new Error(`Oyuncu beceri profili alınamadı: ${p.username || p.userId}`);
          }
          const mode = calculatePlayerSkillMode(p);
          return {
            ...p,
            ...mode,
          };
        });
        persistMilitaryUnitData(muId, json);
        return json;
      }
    }
  } catch (err) {
    console.warn("Backend proxy /api/mu-data not available, trying direct WarEra API fetch...", err);
  }

  // Step 2: Fallback to direct WarEra API fetch
  try {
    const directData = await fetchDirectFromWarEra(muId);
    persistMilitaryUnitData(muId, directData);
    return directData;
  } catch (directErr) {
    console.error("Direct WarEra API fetch failed:", directErr);
  }

  throw new Error("Bağış verileri WarEra API'sinden alınamadı. Lütfen API limitinin yenilenmesini bekleyip tekrar deneyin.");
}

/**
 * Fetches country-wide statistics across tracked armies
 * 1. Checks localStorage cache
 * 2. Tries /api/country-stats
 * 3. Falls back to direct WarEra batch fetch in parallel
 */
export async function fetchCountryStats(
  forceRefresh = false,
): Promise<CountryStatsResponse> {
  const cacheKey = "warera_country_stats_cache_v6";
  if (!forceRefresh) {
    try {
      const stored = localStorage.getItem(cacheKey);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (
          Date.now() - parsed.timestamp < 3600 * 1000 &&
          parsed.data?.levelStats?.[0]?.combatCount !== undefined &&
          includesRequiredCountryStatsArmies(parsed.data?.armies)
        ) {
          return parsed.data;
        }
      }
    } catch (e) {}
  }

  // 1. Try local serverless /api/country-stats
  try {
    const userKey = getUserApiKey();
    const reqHeaders: Record<string, string> = {};
    if (userKey) {
      reqHeaders["X-User-Api-Key"] = userKey;
    }

    const res = await fetch(
      `/api/country-stats${forceRefresh ? "?refresh=true" : ""}`,
      {
        headers: reqHeaders,
      },
    );
    if (res.ok) {
      const json = await res.json();
      if (
        json &&
        json.success &&
        Array.isArray(json.levelStats) &&
        json.levelStats.length > 0 &&
        json.levelStats[0].combatCount !== undefined &&
        includesRequiredCountryStatsArmies(json.armies)
      ) {
        try {
          localStorage.setItem(
            cacheKey,
            JSON.stringify({ data: json, timestamp: Date.now() }),
          );
        } catch (e) {}
        return json;
      }
    }
  } catch (err) {
    console.warn(
      "Could not fetch /api/country-stats, attempting direct client fetch...",
      err,
    );
  }

  // 2. Direct client fetch fallback across configured armies in parallel
  const armies = [...COUNTRY_STATS_ARMIES];

  try {
    const muPromises = armies.map(async (army) => {
      try {
        const muUrl = `https://api2.warera.io/trpc/mu.getById?input=${encodeURIComponent(JSON.stringify({ muId: army.id }))}`;
        const res = await fetchWithTokens(muUrl);
        if (res.ok) {
          const json = await res.json();
          const m = json?.result?.data?.members;
          if (Array.isArray(m)) return m;
        }
      } catch (e) {}
      return [];
    });

    const muResults = await Promise.all(muPromises);
    const uniqueIds = Array.from(new Set(muResults.flat()));

    const chunkSize = 25;
    const chunks: string[][] = [];
    for (let i = 0; i < uniqueIds.length; i += chunkSize) {
      chunks.push(uniqueIds.slice(i, i + chunkSize));
    }

    const batchPromises = chunks.map(async (chunk) => {
      const batchInput: Record<string, { userId: string }> = {};
      chunk.forEach((id, idx) => {
        batchInput[String(idx)] = { userId: id };
      });
      const batchUrl = `https://api2.warera.io/trpc/${chunk.map(() => "user.getUserById").join(",")}?batch=1&input=${encodeURIComponent(JSON.stringify(batchInput))}`;
      const bRes = await fetchWithTokens(batchUrl);
      if (bRes.ok) {
        const bJson = await bRes.json();
        const items = Array.isArray(bJson) ? bJson : [bJson];
        return items
          .map((item: any) => item?.result?.data?.json || item?.result?.data)
          .filter(Boolean);
      }
      return [];
    });

    const batchResults = await Promise.all(batchPromises);
    const players: {
      level: number;
      factoryLimit: number;
      wealth: number;
      isEconomy: boolean;
    }[] = [];

    const uniqueUsers = new Map<string, any>();
    for (const user of batchResults.flat()) {
      const userId = user?._id || user?.id;
      if (userId) uniqueUsers.set(userId, user);
    }
    if (
      uniqueUsers.size !== uniqueIds.length ||
      Array.from(uniqueUsers.values()).some((user: any) => !user?.skills || typeof user.skills !== "object")
    ) {
      throw new Error(
        "Oyuncu beceri profilleri eksik; ekonomi/savaşçı dağılımı hesaplanamadı.",
      );
    }

    uniqueUsers.forEach((u: any) => {
      const level = Number(u.leveling?.level || 1);
      const comp = u.skills?.companies;
      const factoryLimit = Number(
        comp?.total ?? 2 + (comp?.level || 0) + (comp?.prestige || 0),
      );
      const wealth = Number(u.rankings?.userWealth?.value ?? u.wealth ?? 0);

      const { isEconomy } = calculatePlayerSkillMode(u);

      players.push({ level, factoryLimit, wealth, isEconomy });
    });

    const byLevel: Record<
      number,
      {
        level: number;
        playerCount: number;
        combatCount: number;
        economyCount: number;
        combatFactories: number;
        economyFactories: number;
        combatAutomatedLevel: number;
        economyAutomatedLevel: number;
        combatWealth: number;
        economyWealth: number;
        totalFactories: number;
        totalAutomatedLevel: number;
        totalWealth: number;
      }
    > = {};
    const totalCount = players.length || 1;
    let totalCombatPlayers = 0;
    let totalEconomyPlayers = 0;

    players.forEach((p) => {
      if (!byLevel[p.level]) {
        byLevel[p.level] = {
          level: p.level,
          playerCount: 0,
          combatCount: 0,
          economyCount: 0,
          combatFactories: 0,
          economyFactories: 0,
          combatAutomatedLevel: 0,
          economyAutomatedLevel: 0,
          combatWealth: 0,
          economyWealth: 0,
          totalFactories: 0,
          totalAutomatedLevel: 0,
          totalWealth: 0,
        };
      }
      byLevel[p.level].playerCount++;
      const estEngine = Math.min(7, Math.max(3, Math.floor(p.level / 7) + 2));
      const estAutomated = p.factoryLimit * estEngine;

      if (p.isEconomy) {
        byLevel[p.level].economyCount++;
        byLevel[p.level].economyFactories += p.factoryLimit;
        byLevel[p.level].economyAutomatedLevel += estAutomated;
        byLevel[p.level].economyWealth += p.wealth || 0;
        totalEconomyPlayers++;
      } else {
        byLevel[p.level].combatCount++;
        byLevel[p.level].combatFactories += p.factoryLimit;
        byLevel[p.level].combatAutomatedLevel += estAutomated;
        byLevel[p.level].combatWealth += p.wealth || 0;
        totalCombatPlayers++;
      }
      byLevel[p.level].totalFactories += p.factoryLimit;
      byLevel[p.level].totalWealth += p.wealth || 0;
      byLevel[p.level].totalAutomatedLevel += estAutomated;
    });

    const levelStats = Object.values(byLevel)
      .sort((a, b) => a.level - b.level)
      .map((item) => {
        const count = item.playerCount;
        const cCount = item.combatCount;
        const eCount = item.economyCount;

        return {
          level: item.level,
          playerCount: count,
          percentage: Number(((count / totalCount) * 100).toFixed(1)),
          combatCount: cCount,
          economyCount: eCount,
          combatRatio:
            count > 0 ? Number(((cCount / count) * 100).toFixed(1)) : 0,
          economyRatio:
            count > 0 ? Number(((eCount / count) * 100).toFixed(1)) : 0,

          combatFactories: item.combatFactories,
          economyFactories: item.economyFactories,
          avgCombatFactories:
            cCount > 0 ? Number((item.combatFactories / cCount).toFixed(2)) : 0,
          avgEconomyFactories:
            eCount > 0
              ? Number((item.economyFactories / eCount).toFixed(2))
              : 0,

          combatAutomatedLevel: item.combatAutomatedLevel,
          economyAutomatedLevel: item.economyAutomatedLevel,
          avgCombatAutomatedLevel:
            cCount > 0
              ? Number((item.combatAutomatedLevel / cCount).toFixed(1))
              : 0,
          avgEconomyAutomatedLevel:
            eCount > 0
              ? Number((item.economyAutomatedLevel / eCount).toFixed(1))
              : 0,

          combatWealth: item.combatWealth,
          economyWealth: item.economyWealth,
          avgCombatWealth:
            cCount > 0 ? Math.round(item.combatWealth / cCount) : 0,
          avgEconomyWealth:
            eCount > 0 ? Math.round(item.economyWealth / eCount) : 0,

          avgFactories:
            count > 0 ? Number((item.totalFactories / count).toFixed(2)) : 0,
          totalFactories: item.totalFactories,
          avgAutomatedLevel:
            count > 0
              ? Number((item.totalAutomatedLevel / count).toFixed(1))
              : 0,
          totalAutomatedLevel: item.totalAutomatedLevel,
          avgWealth: count > 0 ? Math.round(item.totalWealth / count) : 0,
          totalWealth: item.totalWealth,
        };
      });

    const result: CountryStatsResponse = {
      success: true,
      totalArmies: armies.length,
      totalPlayers: players.length,
      totalCombatPlayers,
      totalEconomyPlayers,
      armies,
      levelStats,
      generatedAt: new Date().toISOString(),
    };

    try {
      localStorage.setItem(
        cacheKey,
        JSON.stringify({ data: result, timestamp: Date.now() }),
      );
    } catch (e) {}

    return result;
  } catch (clientErr) {
    console.error("Direct country stats fetch failed:", clientErr);
    throw clientErr;
  }
}

const MILITARY_OVERVIEW_STORAGE_KEY_PREFIX = "warera_mil_overview_v6_";

export function getCachedMilitaryOverview(
  muId: string = DEFAULT_MU_ID,
): MilitaryOverviewData | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(
      `${MILITARY_OVERVIEW_STORAGE_KEY_PREFIX}${muId}`,
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.data) {
      return parsed.data;
    }
  } catch (e) {}
  return null;
}

export async function fetchMilitaryOverview(
  muId: string = DEFAULT_MU_ID,
  forceRefresh = false,
): Promise<MilitaryOverviewData> {
  const cacheKey = `${MILITARY_OVERVIEW_STORAGE_KEY_PREFIX}${muId}`;

  if (!forceRefresh) {
    const cached = getCachedMilitaryOverview(muId);
    if (cached) {
      return cached;
    }
  }

  const endpoint = `/api/military-overview?muId=${encodeURIComponent(muId)}${forceRefresh ? "&refresh=true" : ""}`;
  const res = await fetch(endpoint);
  if (!res.ok) {
    throw new Error(`Ordu genel bilgileri alınamadı (${res.status})`);
  }
  const json: MilitaryOverviewResponse = await res.json();
  if (!json.success || !json.data) {
    throw new Error(json.error || "Ordu bilgileri yüklenemedi");
  }

  try {
    localStorage.setItem(
      cacheKey,
      JSON.stringify({ data: json.data, timestamp: Date.now() }),
    );
  } catch (e) {}

  return json.data;
}

const MILITARY_DETAILS_STORAGE_KEY_PREFIX = "warera_mil_details_v2_";

export function getCachedMilitaryDetails(
  muId: string = DEFAULT_MU_ID,
): MilitaryDetailsData | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(
      `${MILITARY_DETAILS_STORAGE_KEY_PREFIX}${muId}`,
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.data) {
      return parsed.data;
    }
  } catch (e) {}
  return null;
}

export async function fetchMilitaryDetails(
  muId: string = DEFAULT_MU_ID,
  forceRefresh = false,
): Promise<MilitaryDetailsData> {
  const cacheKey = `${MILITARY_DETAILS_STORAGE_KEY_PREFIX}${muId}`;

  if (!forceRefresh) {
    const cached = getCachedMilitaryDetails(muId);
    if (cached) {
      return cached;
    }
  }

  const endpoint = `/api/military-details?muId=${encodeURIComponent(muId)}${forceRefresh ? "&refresh=true" : ""}`;
  const res = await fetch(endpoint);
  if (!res.ok) {
    throw new Error(`Ordu detaylı bilgileri alınamadı (${res.status})`);
  }
  const json: MilitaryDetailsResponse = await res.json();
  if (!json.success || !json.data) {
    throw new Error(json.error || "Ordu detay bilgileri yüklenemedi");
  }

  try {
    localStorage.setItem(
      cacheKey,
      JSON.stringify({ data: json.data, timestamp: Date.now() }),
    );
  } catch (e) {}

  return json.data;
}

const COMBAT_TELEMETRY_STORAGE_KEY_PREFIX = "warera_combat_telemetry_v3_";

export function getCachedCombatTelemetry(
  muId: string = DEFAULT_MU_ID,
): CombatTelemetryData | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(
      `${COMBAT_TELEMETRY_STORAGE_KEY_PREFIX}${muId}`,
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.data) {
      return parsed.data;
    }
  } catch (e) {}
  return null;
}

export async function fetchCombatTelemetry(
  muId: string = DEFAULT_MU_ID,
  forceRefresh = false,
): Promise<CombatTelemetryData> {
  const cacheKey = `${COMBAT_TELEMETRY_STORAGE_KEY_PREFIX}${muId}`;

  if (!forceRefresh) {
    const cached = getCachedCombatTelemetry(muId);
    if (cached) {
      return cached;
    }
  }

  const endpoint = `/api/combat-telemetry?muId=${encodeURIComponent(muId)}${forceRefresh ? "&refresh=true" : ""}`;
  const res = await fetch(endpoint);
  if (!res.ok) {
    throw new Error(`Ordu telemetri bilgileri alınamadı (${res.status})`);
  }
  const json: CombatTelemetryResponse = await res.json();
  if (!json.success || !json.data) {
    throw new Error(json.error || "Ordu telemetri bilgileri yüklenemedi");
  }

  try {
    localStorage.setItem(
      cacheKey,
      JSON.stringify({ data: json.data, timestamp: Date.now() }),
    );
  } catch (e) {}

  return json.data;
}

// Daily Baseline Damage Engine - Calculated strictly against 02:55 snapshot
export function getDailyDamageForMember(
  userId: string,
  currentWeeklyDamage: number,
  baselineWeeklyDamage?: number,
  weeklyResetActive = false,
): number {
  return calculateLiveDailyDamage(
    currentWeeklyDamage,
    baselineWeeklyDamage,
    weeklyResetActive,
  );
}

export async function fetchDailyDamageSnapshots(): Promise<DailyDamageSnapshotsResponse> {
  try {
    const res = await fetch("/api/daily-damage-snapshots");
    if (res.ok) {
      return await res.json();
    }
  } catch (_) {}

  // Fallback to Vercel Serverless cron route with action=list
  const resFallback = await fetch("/api/cron/record-daily-damage?action=list");
  if (!resFallback.ok) {
    throw new Error("Snapshot verileri alınamadı");
  }
  return resFallback.json();
}

export interface CitizenXpHistoryPoint {
  date: string;
  xp: number;
  level: number;
}

export interface CitizenXpHistoryPlayer {
  userId: string;
  username: string;
  countryKey: string;
  countryName: string;
  points: CitizenXpHistoryPoint[];
}

export interface CitizenXpTrackingHistory {
  success: boolean;
  dates: string[];
  latestDate: string | null;
  totalSnapshots: number;
  tracking: Array<{
    date: string;
    complete: boolean;
    trackedPlayers: number;
    failedProfiles: number;
    countries: Array<{ key: string; label: string; complete: boolean; players: number; error?: string }>;
    error?: string;
  }>;
  players: CitizenXpHistoryPlayer[];
}

export interface WeeklyDamageRanking {
  weekEnding: string;
  capturedAt: string;
  complete: boolean;
  expectedPlayers: number;
  profiledPlayers: number;
  players: Array<{
    id: string;
    name: string;
    countryName: string;
    weeklyDamage: number;
    url: string;
  }>;
}

export async function fetchWeeklyDamageRankingHistory(): Promise<WeeklyDamageRanking[]> {
  const response = await fetch("/api/daily-damage-snapshots?weeklyDamageHistory=true", { cache: "no-store" });
  let payload: any;
  try {
    payload = await response.json();
  } catch {
    throw new Error("Haftalık hasar arşivi yanıtı okunamadı.");
  }
  if (!response.ok || payload?.success !== true || !Array.isArray(payload.rankings)) {
    throw new Error(payload?.error || `Haftalık hasar arşivi alınamadı (${response.status}).`);
  }
  return payload.rankings as WeeklyDamageRanking[];
}

export async function fetchCitizenXpTrackingHistory(): Promise<CitizenXpTrackingHistory> {
  const response = await fetch("/api/daily-damage-snapshots?xpHistory=true", { cache: "no-store" });
  let payload: any;
  try {
    payload = await response.json();
  } catch {
    throw new Error("XP geçmişi yanıtı okunamadı.");
  }
  if (!response.ok || payload?.success !== true || !Array.isArray(payload.players)) {
    throw new Error(payload?.error || `XP geçmişi alınamadı (${response.status}).`);
  }
  return payload as CitizenXpTrackingHistory;
}

export async function triggerDailySnapshotCron(): Promise<any> {
  const res = await fetch("/api/cron/record-daily-damage", { method: "POST" });
  if (!res.ok) {
    throw new Error("Snapshot cron tetiklenemedi");
  }
  return res.json();
}

export interface ArmyDailyRankItem {
  rank: number;
  muId: string;
  name: string;
  avatarUrl?: string;
  memberCount: number;
  todayDamage: number;
  weeklyDamage: number;
  avgDamagePerMember: number;
  topStriker: {
    username: string;
    damage: number;
    weeklyDamage: number;
  };
}

export interface AllArmiesDailySummaryResponse {
  success: boolean;
  timestamp: number;
  dateStr: string;
  baselineDate: string;
  totalTodayDamage: number;
  totalWeeklyDamage: number;
  totalMembers: number;
  armies: ArmyDailyRankItem[];
}

export async function fetchAllArmiesDailySummary(
  forceRefresh = false,
): Promise<AllArmiesDailySummaryResponse> {
  const url = `/api/all-armies-daily-summary${forceRefresh ? "?refresh=true" : ""}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(
      `Tüm orduların günlük hasar özeti alınamadı (${res.status})`,
    );
  }
  return res.json();
}

export interface AllArmiesDailyDamageHistoryRecord {
  date: string;
  totalDamage: number;
  trackedArmyCount: number;
  expectedArmyCount: number;
  isComplete: boolean;
  capturedAt: string;
}

export async function fetchAllArmiesDailyDamageHistory(
  from: string,
  to: string,
): Promise<AllArmiesDailyDamageHistoryRecord[]> {
  const params = new URLSearchParams({ history: "true", from, to });
  const res = await fetch(`/api/all-armies-daily-summary?${params.toString()}`);
  const result = await res.json();
  if (!res.ok || !result.success || !Array.isArray(result.records)) {
    throw new Error(result.error || `Hasar geçmişi alınamadı (${res.status})`);
  }
  return result.records;
}

export interface CompanyCalculationItem {
  id: string;
  name: string;
  itemCode: string;
  itemPrice: number;
  autoLevel: number;
  dailyAutoProduction: number;
  dailyAutoItemsProduced?: number;
  dailyAutoMaterialCost?: number;
  dailyAutoIncome: number;
  workerEstimate: {
    production: number;
    wage: number;
    managerCost: number;
    toolboxes?: number;
    cap?: number;
  };
  dailyWorkerProduction: number;
  dailyWorkerItemsProduced?: number;
  dailyWorkerMaterialCost?: number;
  dailyWage: number;
  dailyManagerCost: number;
  dailyWorkerIncome: number;
  workerEstimateError?: string;
  companyTotalIncome: number;
  isActive: boolean;
  storageLevel: number;
  breakRoomLevel: number;
  production: number;
  conversion?: {
    prodRequired: number;
    inputItem: string | null;
    inputQty: number;
    label: string;
    inputItemPrice?: number;
  };
}

export interface PlayerCompanyCalculationResponse {
  success: boolean;
  userId: string;
  username: string;
  level: number;
  prestigeLevel: number;
  wealth: number;
  factoryLimit: number;
  totalOwnedFactories: number;
  activeFactoryCount: number;
  companies: CompanyCalculationItem[];
  activeCompanies: CompanyCalculationItem[];
  passiveCompanies: CompanyCalculationItem[];
  totalAutoIncome: number;
  totalWorkerIncome: number;
  totalDailyRevenue: number;
  isEligible: boolean;
  donationRate: number;
  donationRateLabel: string;
  dailyDonationTarget: number;
  statusReason: string;
  timestamp: number;
}

export async function fetchPlayerCompanyCalculation(
  userId: string,
  forceRefresh = false,
): Promise<PlayerCompanyCalculationResponse> {
  const customKey = getUserApiKey();
  const headers: Record<string, string> = {};
  if (customKey) headers["x-user-api-key"] = customKey;

  const url = `/api/player-factories?userId=${encodeURIComponent(userId)}${forceRefresh ? "&refresh=true" : ""}`;
  const res = await fetch(url, { headers });
  if (!res.ok) {
    throw new Error(`Oyuncu şirket hesaplaması alınamadı (${res.status})`);
  }
  return res.json();
}

export async function fetchPlayerCompanyCalculations(
  userIds: string[],
  signal?: AbortSignal,
): Promise<{
  calculations: Record<string, PlayerCompanyCalculationResponse>;
  errors: Record<string, string>;
}> {
  const customKey = getUserApiKey();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (customKey) headers["x-user-api-key"] = customKey;

  const res = await fetch("/api/player-factories", {
    method: "POST",
    headers,
    body: JSON.stringify({ userIds }),
    signal,
  });
  let payload: any;
  try {
    payload = await res.json();
  } catch {
    throw new Error(`Toplu şirket hesaplaması alınamadı (${res.status})`);
  }
  if (!res.ok || payload?.success !== true) {
    throw new Error(payload?.error || `Toplu şirket hesaplaması alınamadı (${res.status})`);
  }
  return {
    calculations: payload.calculations || {},
    errors: payload.errors || {},
  };
}

export interface ManagementMemberItem {
  userId: string;
  username: string;
  role: string;
  level: number;
  prestigeLevel: number;
  wealth: number;
  lastActive: string | null;
  isActive: boolean;
  playerMode: "economy" | "combat";
  playerModeByDate?: Record<string, "economy" | "combat">;
  donationTargetsByDate?: Record<string, {
    target: number;
    revenue: number | null;
    autoIncome?: number | null;
    workerIncome?: number | null;
    rate: number;
    eligible: boolean;
    playerMode: "economy" | "combat";
    level: number;
    prestigeLevel?: number;
    wealth: number;
    lastActive?: string | null;
    isActive?: boolean;
    incomeCalculated?: boolean;
    calculationVersion?: number;
    source: "companies" | "fallback" | "policy";
    capturedAt: string;
  }>;
  donationBalanceBeforeWeek?: number;
  donationBalanceDateBeforeWeek?: string;
  isFighter: boolean;
  potentialDamage: number;
  isEconomy?: boolean;
  ecoSkillPoints?: number;
  totalSkillPoints?: number;
  latestDonations?: DonationItem[];
  exemptReason?: "inactive" | "combat_mode" | "low_level" | null;
  health: { current: number; max: number; percentage: number };
  hunger: { current: number; max: number; percentage: number };
  todayDamage: number;
  weeklyDamage: number;
  isEligible: boolean;
  multiplier: number;
  targetDonation: number;
  collectedDonation: number;
  donationsByDate?: Record<string, { country: number; mu: number; total: number }>;
  remainingDonation: number;
  status: "completed" | "partial" | "pending" | "exempt";
  autoIncome?: number;
  workerIncome?: number;
  totalDailyRevenue?: number;
  incomeCalculated?: boolean;
  donationRate?: number;
  factoryCalculation?: PlayerCompanyCalculationResponse;
}

export interface ManagementArmyItem {
  muId: string;
  name: string;
  avatarUrl: string;
  dataAvailable?: boolean;
  dataError?: string;
  memberCount: number;
  health: { current: number; max: number; percentage: number };
  hunger: { current: number; max: number; percentage: number };
  todayDamage: number;
  potentialDamage: number;
  weeklyDamage: number;
  donations: {
    targetDonation: number;
    collectedDonation: number;
    remainingDonation: number;
    completionPercentage: number;
    eligibleMemberCount: number;
    completedMemberCount: number;
  };
  members: ManagementMemberItem[];
}

export interface ManagementOverviewResponse {
  success: boolean;
  timestamp: number;
  effectiveDate: string;
  baselineDate: string;
  alliance: {
    totalMembers: number;
    totalHealth: { current: number; max: number; percentage: number };
    totalHunger: { current: number; max: number; percentage: number };
    totalTodayDamage: number;
    totalPotentialDamage: number;
    donations: {
      totalTarget: number;
      totalCollected: number;
      totalRemaining: number;
      completionPercentage: number;
    };
  };
  armies: ManagementArmyItem[];
  donationTargetsRefresh?: {
    success: boolean;
    updatedUsers: number;
    updatedDays: number;
    failedUsers: number;
    errors: Record<string, string>;
    error?: string;
  };
}

export interface ManagementTreasuryTransaction {
  id: string;
  createdAt: string;
  type: string;
  category: string;
  direction: string;
  amount: number;
  flow: number;
  player: string;
  counterparty: string;
}

export interface ManagementTreasuryResponse {
  success: boolean;
  fetchedAt: string;
  country: string;
  transactions: ManagementTreasuryTransaction[];
  days: Array<{
    day: string;
    donationsIn: number;
    donationsOut: number;
    transfersIn: number;
    transfersOut: number;
    marketSales: number;
    netFlow: number;
  }>;
  totals: {
    donations7d: number;
    donations30d: number;
    donationOut7d: number;
    transfersIn7d: number;
    transfersOut7d: number;
    sales24h: number;
    sales7d: number;
    netFlow7d: number;
    donors: number;
  };
  topDonors: Array<{ player: string; amount: number }>;
  note: string;
}

export async function fetchManagementTreasury(forceRefresh = false): Promise<ManagementTreasuryResponse> {
  const query = new URLSearchParams({ view: "treasury" });
  if (forceRefresh) query.set("refresh", "true");
  const response = await fetch(`/api/management-overview?${query.toString()}`);
  if (!response.ok) {
    let message = `Hazine hareketleri alınamadı (${response.status})`;
    try { message = (await response.json())?.error || message; } catch {}
    throw new Error(message);
  }
  return response.json();
}

export type ManagementIntelligenceView =
  | "citizens"
  | "factory-audit"
  | "country-wars"
  | "country-tracker"
  | "alliance-damage";

export async function fetchManagementIntelligence<T = Record<string, any>>(
  view: ManagementIntelligenceView,
  forceRefresh = false,
  queryParams: Record<string, string> = {},
): Promise<T> {
  const query = new URLSearchParams({ view });
  Object.entries(queryParams).forEach(([key, value]) => query.set(key, value));
  if (forceRefresh) query.set("refresh", "true");
  const response = await fetch(`/api/management-overview?${query.toString()}`);
  let payload: any = null;
  try {
    payload = await response.json();
  } catch {}
  if (!response.ok || payload?.success === false) {
    throw new Error(payload?.error || `Yönetim verileri alınamadı (${response.status})`);
  }
  return payload as T;
}

const managementOverviewClientCache = new Map<
  string,
  { timestamp: number; data: ManagementOverviewResponse }
>();
const MANAGEMENT_OVERVIEW_CACHE_LIMIT = 8;
const MANAGEMENT_TODAY_CACHE_TTL_MS = 30 * 1000;
const MANAGEMENT_HISTORY_CACHE_TTL_MS = 3 * 60 * 1000;
function managementOverviewIncludesRequiredArmies(
  response: ManagementOverviewResponse | null | undefined,
): response is ManagementOverviewResponse {
  const armyIds = response?.armies?.map((army) => army.muId) ?? [];
  const expectedArmyIds = TRACKED_ARMIES.map((army) => army.id);
  return Boolean(
    response?.success &&
    armyIds.length === expectedArmyIds.length &&
    new Set(armyIds).size === expectedArmyIds.length &&
    expectedArmyIds.every((id) => armyIds.includes(id)),
  );
}

export async function fetchManagementOverview(
  date?: string,
  forceRefresh = false,
  signal?: AbortSignal,
  includeDonations = true,
): Promise<ManagementOverviewResponse> {
  const params = new URLSearchParams();
  if (date) params.set("date", date);
  if (forceRefresh) params.set("refresh", "true");
  if (!includeDonations) params.set("donations", "false");
  const queryStr = params.toString() ? `?${params.toString()}` : "";

  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Istanbul",
  }).format(new Date());
  const effectiveDate = date || today;
  const cacheKey = `${includeDonations ? "full_v18" : "armies_v18"}:${effectiveDate}`;
  const cacheTtlMs =
    effectiveDate === today
      ? MANAGEMENT_TODAY_CACHE_TTL_MS
      : MANAGEMENT_HISTORY_CACHE_TTL_MS;
  const cached = managementOverviewClientCache.get(cacheKey);

  if (
    !forceRefresh &&
    cached &&
    managementOverviewIncludesRequiredArmies(cached.data) &&
    Date.now() - cached.timestamp < cacheTtlMs
  ) {
    return cached.data;
  }

  const userApiKey = getUserApiKey();
  const requestOptions: RequestInit = {
    signal,
    ...(userApiKey ? { headers: { "X-User-API-Key": userApiKey } } : {}),
  };
  let res = await fetch(`/api/management-overview${queryStr}`, requestOptions);
  for (let retry = 0; res.status === 429 && retry < 2; retry++) {
    const retryAfter = Math.max(
      1,
      Number(res.headers.get("Retry-After")) || 60,
    );
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("Request aborted", "AbortError"));
        return;
      }
      const onAbort = () => {
        clearTimeout(timeout);
        reject(new DOMException("Request aborted", "AbortError"));
      };
      const timeout = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, retryAfter * 1000);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    res = await fetch(`/api/management-overview${queryStr}`, requestOptions);
  }
  if (!res.ok) {
    if (res.status === 429) {
      throw new Error(
        "WarEra API istek sınırına ulaşıldı. Limit sıfırlanınca Yenile ile tekrar deneyin.",
      );
    }
    let errorMessage = `Yönetim modu verileri alınamadı (${res.status})`;
    try {
      const errorPayload = await res.json();
      if (errorPayload?.error) errorMessage = errorPayload.error;
    } catch {}
    throw new Error(errorMessage);
  }

  let payload: ManagementOverviewResponse = await res.json();

  if (!managementOverviewIncludesRequiredArmies(payload)) {
    throw new Error("Yönetim verileri eksik; doğru veri alınana kadar gösterim durduruldu.");
  }

  managementOverviewClientCache.delete(cacheKey);
  managementOverviewClientCache.set(cacheKey, {
    timestamp: Date.now(),
    data: payload,
  });
  if (managementOverviewClientCache.size > MANAGEMENT_OVERVIEW_CACHE_LIMIT) {
    const oldestKey = managementOverviewClientCache.keys().next().value;
    if (oldestKey) managementOverviewClientCache.delete(oldestKey);
  }
  return payload;
}
