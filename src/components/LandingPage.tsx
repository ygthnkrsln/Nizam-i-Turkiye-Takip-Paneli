import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  BarChart3,
  Calculator,
  ChevronRight,
  Crosshair,
  Factory,
  Flame,
  Handshake,
  HeartHandshake,
  LoaderCircle,
  Map,
  RefreshCw,
  Shield,
  ShoppingCart,
  Sparkles,
  Swords,
  Trophy,
  Users,
  WalletCards,
  Wifi,
} from "lucide-react";
import type { ActiveTab } from "../App";
import { fetchMarketPrices } from "../services/wareraApi";
import { TurkEraLogo } from "./TurkEraLogo";

interface LandingPageProps {
  onNavigateTab: (tab: ActiveTab) => void;
}

type SummaryData = {
  totalTodayDamage: number;
  totalMembers: number;
  armies: Array<{ name: string; memberCount: number; todayDamage: number }>;
};

type SnapshotData = {
  latestDate: string | null;
  previousDate: string | null;
  totalSnapshots: number;
  supabaseConnected: boolean;
};

type CountryData = {
  totalArmies: number;
  totalPlayers: number;
};

const categoryCards: Array<{
  label: string;
  theme: "emerald" | "rose" | "amber" | "sky";
  description: string;
  icon: React.ElementType;
  tabs: Array<{ id: ActiveTab; title: string; icon: React.ElementType }>;
}> = [
  {
    label: "Ekonomi",
    theme: "emerald",
    description: "Bağış, fiyatlar ve ülke kaynaklarının merkezi.",
    icon: WalletCards,
    tabs: [
      { id: "mgmtDonations", title: "Bağış Takibi", icon: HeartHandshake },
      { id: "marketPrices", title: "Market Fiyatları", icon: ShoppingCart },
      { id: "countryStats", title: "Ülke İstatistikleri", icon: BarChart3 },
      { id: "mgmtCountryTracker", title: "Ülke Takibi & Karşılaştırma", icon: Map },
      { id: "mgmtFactoryAudit", title: "Fabrika Konum Takibi", icon: Factory },
    ],
  },
  {
    label: "Savaş",
    theme: "rose",
    description: "Askerî güç, hasar ve savaş telemetrisi.",
    icon: Swords,
    tabs: [
      { id: "combatArmyInfo", title: "Ordu Bilgisi", icon: Shield },
      { id: "combatDetails", title: "Detaylı Bilgi", icon: Crosshair },
      { id: "combatDamage", title: "Hasar", icon: Flame },
      { id: "countryWars", title: "Türkiye & Kamerun Savaşları", icon: Crosshair },
      { id: "countryDamageRanking", title: "Haftalık Hasar Sıralaması", icon: Trophy },
    ],
  },
  {
    label: "Yönetim",
    theme: "amber",
    description: "Vatandaşlar, birlikler ve ittifak genel görünümü.",
    icon: Users,
    tabs: [
      { id: "mgmtCitizens", title: "Vatandaşlar & Hükümet", icon: Users },
      { id: "mgmtArmies", title: "Ordu Takibi", icon: Shield },
      { id: "allianceDamage", title: "İttifak Hasarı", icon: Handshake },
    ],
  },
  {
    label: "Araçlar",
    theme: "sky",
    description: "Seviye ve hasar planlama yardımcıları.",
    icon: Calculator,
    tabs: [
      { id: "levelCalculator", title: "Seviye Hesaplayıcı", icon: Calculator },
      { id: "prestigeOptimizer", title: "Prestij - Hasar Optimizasyonu", icon: Sparkles },
      { id: "damageOptimization", title: "Hasar Optimizasyonu", icon: Swords },
    ],
  },
];

const themeStyles = {
  emerald: {
    border: "border-emerald-500/20",
    icon: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300",
    title: "text-emerald-300",
    linkHover: "hover:border-emerald-400/25 hover:bg-emerald-950/20",
  },
  rose: {
    border: "border-rose-500/20",
    icon: "border-rose-500/25 bg-rose-500/10 text-rose-300",
    title: "text-rose-300",
    linkHover: "hover:border-rose-400/25 hover:bg-rose-950/20",
  },
  amber: {
    border: "border-amber-500/20",
    icon: "border-amber-500/25 bg-amber-500/10 text-amber-300",
    title: "text-amber-300",
    linkHover: "hover:border-amber-400/25 hover:bg-amber-950/20",
  },
  sky: {
    border: "border-cyan-500/20",
    icon: "border-cyan-500/25 bg-cyan-500/10 text-cyan-300",
    title: "text-cyan-300",
    linkHover: "hover:border-cyan-400/25 hover:bg-cyan-950/20",
  },
};

const numberFormat = new Intl.NumberFormat("tr-TR");

export const LandingPage: React.FC<LandingPageProps> = ({ onNavigateTab }) => {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [summary, setSummary] = useState<SummaryData | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotData | null>(null);
  const [countries, setCountries] = useState<CountryData | null>(null);
  const [marketItemCount, setMarketItemCount] = useState<number | null>(null);
  const [healthConnected, setHealthConnected] = useState<boolean | null>(null);
  const [failedSources, setFailedSources] = useState<string[]>([]);

  const loadDashboard = async (refresh = false) => {
    if (refresh) setRefreshing(true);
    else setLoading(true);
    setFailedSources([]);

    const [summaryResult, snapshotResult, countryResult, marketResult, healthResult] = await Promise.allSettled([
      fetch("/api/all-armies-daily-summary").then(async (response) => {
        const payload = await response.json();
        if (!response.ok || payload?.success !== true) throw new Error("Hasar özeti");
        return payload as SummaryData;
      }),
      fetch("/api/daily-damage-snapshots").then(async (response) => {
        const payload = await response.json();
        if (!response.ok || payload?.success !== true) throw new Error("Snapshot");
        return payload as SnapshotData;
      }),
      fetch("/api/country-stats").then(async (response) => {
        const payload = await response.json();
        if (!response.ok || payload?.success !== true) throw new Error("Ülke istatistikleri");
        return payload as CountryData;
      }),
      fetchMarketPrices(),
      fetch("/api/health").then(async (response) => {
        const payload = await response.json();
        return response.ok && payload?.status === "ok";
      }),
    ]);

    const failures: string[] = [];
    if (summaryResult.status === "fulfilled") setSummary(summaryResult.value);
    else { setSummary(null); failures.push("Askerî hasar"); }
    if (snapshotResult.status === "fulfilled") setSnapshots(snapshotResult.value);
    else { setSnapshots(null); failures.push("Veri snapshot'ları"); }
    if (countryResult.status === "fulfilled") setCountries(countryResult.value);
    else { setCountries(null); failures.push("Ülke istatistikleri"); }
    if (marketResult.status === "fulfilled") setMarketItemCount(Object.keys(marketResult.value).length);
    else { setMarketItemCount(null); failures.push("Market fiyatları"); }
    if (healthResult.status === "fulfilled") setHealthConnected(healthResult.value);
    else { setHealthConnected(false); failures.push("Sistem sağlık"); }
    setFailedSources(failures);
    setLoading(false);
    setRefreshing(false);
  };

  useEffect(() => {
    void loadDashboard();
  }, []);

  const currentDate = useMemo(
    () => new Intl.DateTimeFormat("tr-TR", { dateStyle: "full" }).format(new Date()),
    [],
  );

  const topArmy = summary?.armies?.[0] ?? null;
  const stats = [
    {
      label: "Takip Edilen Vatandaş",
      value: countries?.totalPlayers,
      description: "Ülke istatistiklerinde görünen benzersiz vatandaş",
      icon: Users,
      tone: "text-cyan-300",
      border: "border-cyan-500/20",
    },
    {
      label: "Aktif Birlik",
      value: countries?.totalArmies,
      description: "Ülke istatistikleri için taranan birlik sayısı",
      icon: Shield,
      tone: "text-emerald-300",
      border: "border-emerald-500/20",
    },
    {
      label: "Bugünkü Askerî Hasar",
      value: summary?.totalTodayDamage,
      description: "Takip edilen orduların güncel toplamı",
      icon: Flame,
      tone: "text-rose-300",
      border: "border-rose-500/20",
    },
    {
      label: "Takip Edilen Asker",
      value: summary?.totalMembers,
      description: "Güncel hasar özetindeki kişi sayısı",
      icon: Crosshair,
      tone: "text-amber-300",
      border: "border-amber-500/20",
    },
    {
      label: "Güncel Market Verisi",
      value: marketItemCount,
      description: marketItemCount === null ? "Veri şu anda alınamadı" : "farklı ürün fiyatı",
      icon: ShoppingCart,
      tone: "text-violet-300",
      border: "border-violet-500/20",
    },
  ];

  return (
    <section className="space-y-5" aria-labelledby="dashboard-title">
      <header className="relative overflow-hidden rounded-2xl border border-cyan-500/20 bg-[#182329] px-5 py-5 sm:px-7 sm:py-6">
        <div className="pointer-events-none absolute inset-y-0 right-0 w-2/5 bg-[radial-gradient(circle_at_right,_rgba(45,212,191,0.12),_transparent_68%)]" />
        <div className="relative flex flex-wrap items-center justify-between gap-5">
          <div className="flex min-w-0 items-center gap-4">
            <div className="grid h-16 w-16 shrink-0 place-items-center rounded-2xl border border-amber-400/25 bg-[#11191E] shadow-[0_10px_30px_rgba(0,0,0,0.25)]">
              <TurkEraLogo className="h-12 w-12 drop-shadow-[0_3px_12px_rgba(223,178,83,0.32)]" />
            </div>
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-[0.22em] text-cyan-300">TürkEra</p>
              <h1 id="dashboard-title" className="mt-1 text-2xl font-black tracking-tight text-white sm:text-3xl">
                Yönetim Merkezi
              </h1>
              <p className="mt-1.5 max-w-xl text-sm text-[#BBE1FA]/65">
                Ekonomik, askerî ve topluluk faaliyetlerinin kontrol merkezi.
              </p>
            </div>
          </div>
          <div className="flex flex-col items-start gap-2 sm:items-end">
            <div className="rounded-lg border border-[#3282B8]/15 bg-[#11191E]/70 px-3 py-2 text-xs text-[#BBE1FA]/70">
              {currentDate}
            </div>
            <div className={`inline-flex items-center gap-2 text-xs font-semibold ${healthConnected ? "text-emerald-300" : "text-amber-300"}`}>
              <span className={`h-2 w-2 rounded-full ${healthConnected ? "bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.75)]" : "bg-amber-400"}`} />
              {healthConnected === null ? "Sistem durumu kontrol ediliyor" : healthConnected ? "Sistem çevrimiçi" : "Sistem durumu doğrulanamadı"}
            </div>
          </div>
        </div>
      </header>

      {failedSources.length > 0 && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/20 bg-amber-950/15 px-4 py-3 text-xs text-amber-100">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>Bazı veriler alınamadı: {failedSources.join(", ")}. Bu kaynaklar için boş durumlar gösteriliyor.</span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-5">
        {stats.map((stat) => {
          const Icon = stat.icon;
          const displayValue = stat.value === undefined || stat.value === null
            ? "—"
            : numberFormat.format(stat.value);
          return (
            <article key={stat.label} className={`min-h-[132px] rounded-xl border ${stat.border} bg-[#182329] p-4 transition duration-200 hover:-translate-y-0.5`}>
              <div className="flex items-start justify-between gap-2">
                <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#BBE1FA]/55">{stat.label}</p>
                <Icon className={`h-4 w-4 shrink-0 ${stat.tone}`} />
              </div>
              <div className={`mt-4 font-mono text-2xl font-black tracking-tight ${stat.tone}`}>
                {loading ? <LoaderCircle className="h-6 w-6 animate-spin text-[#BBE1FA]/35" /> : displayValue}
              </div>
              <p className="mt-2 text-[11px] leading-4 text-[#BBE1FA]/45">
                {stat.value === null && stat.label === "Güncel Market Verisi" ? stat.description : stat.description}
              </p>
            </article>
          );
        })}
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        {categoryCards.map((category) => {
          const style = themeStyles[category.theme];
          const CategoryIcon = category.icon;
          return (
            <section key={category.label} className={`rounded-2xl border ${style.border} bg-[#182329] p-4 sm:p-5`}>
              <header className="mb-4 flex items-start gap-3">
                <div className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl border ${style.icon}`}>
                  <CategoryIcon className="h-5 w-5" />
                </div>
                <div>
                  <h2 className={`text-lg font-bold ${style.title}`}>{category.label}</h2>
                  <p className="mt-0.5 text-xs text-[#BBE1FA]/50">{category.description}</p>
                </div>
              </header>
              <div className="grid gap-1.5">
                {category.tabs.map((tab) => {
                  const TabIcon = tab.icon;
                  return (
                    <button
                      type="button"
                      key={tab.id}
                      onClick={() => onNavigateTab(tab.id)}
                      className={`group flex w-full items-center gap-3 rounded-lg border border-transparent px-3 py-2.5 text-left text-xs font-semibold text-[#BBE1FA]/75 transition duration-150 ${style.linkHover} hover:text-white`}
                    >
                      <TabIcon className={`h-4 w-4 shrink-0 ${style.title}`} />
                      <span className="min-w-0 flex-1 truncate">{tab.title}</span>
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#BBE1FA]/25 transition group-hover:translate-x-0.5 group-hover:text-white" />
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>

      <section className="grid gap-3 md:grid-cols-3">
        <article className="rounded-xl border border-[#3282B8]/15 bg-[#182329] p-4">
          <div className="flex items-center gap-2 text-xs font-bold text-cyan-300"><RefreshCw className="h-4 w-4" />Veri Senkronizasyonu</div>
          <p className="mt-3 text-sm font-semibold text-white">
            {snapshots?.supabaseConnected ? "Supabase bağlı" : snapshots ? "Supabase bağlantısı doğrulanamadı" : "Snapshot verisi alınamadı"}
          </p>
          <p className="mt-1 text-xs text-[#BBE1FA]/45">
            {snapshots?.latestDate ? `Son kayıt: ${snapshots.latestDate} · ${snapshots.totalSnapshots ?? 0} snapshot` : "Kayıt tarihi bulunamadı"}
          </p>
        </article>
        <article className="rounded-xl border border-[#3282B8]/15 bg-[#182329] p-4">
          <div className="flex items-center gap-2 text-xs font-bold text-rose-300"><Flame className="h-4 w-4" />Öne Çıkan Birlik</div>
          <p className="mt-3 text-sm font-semibold text-white">{topArmy?.name || "Veri yok"}</p>
          <p className="mt-1 text-xs text-[#BBE1FA]/45">
            {topArmy ? `${numberFormat.format(topArmy.todayDamage)} günlük hasar · ${numberFormat.format(topArmy.memberCount)} asker` : "Güncel hasar verisi bulunamadı"}
          </p>
        </article>
        <article className="rounded-xl border border-[#3282B8]/15 bg-[#182329] p-4">
          <div className="flex items-center gap-2 text-xs font-bold text-emerald-300"><Wifi className="h-4 w-4" />Sistem Durumu</div>
          <p className="mt-3 text-sm font-semibold text-white">
            {healthConnected ? "API sağlık kontrolü başarılı" : healthConnected === false ? "API sağlık kontrolü başarısız" : "Kontrol bekleniyor"}
          </p>
          <p className="mt-1 text-xs text-[#BBE1FA]/45">Ana veri kaynakları sayfa açılırken kontrol edildi.</p>
        </article>
      </section>

      <button
        type="button"
        onClick={() => void loadDashboard(true)}
        disabled={loading || refreshing}
        className="mx-auto flex items-center gap-2 rounded-lg border border-[#3282B8]/20 bg-[#182329] px-3 py-2 text-xs font-semibold text-[#BBE1FA]/70 transition hover:border-cyan-400/30 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
      >
        {refreshing ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        Verileri yenile
      </button>
    </section>
  );
};
