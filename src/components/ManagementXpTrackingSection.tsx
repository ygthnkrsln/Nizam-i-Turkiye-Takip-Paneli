import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, RefreshCw, Search, TrendingUp, Users, X } from "lucide-react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  CitizenXpHistoryPlayer,
  CitizenXpTrackingHistory,
  fetchCitizenXpTrackingHistory,
} from "../services/wareraApi";

const numberFormat = new Intl.NumberFormat("tr-TR");
const formatNumber = (value: number) => numberFormat.format(value);

function formatDate(value: string) {
  return new Intl.DateTimeFormat("tr-TR", { day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(`${value}T00:00:00`));
}

function getPlayerStats(player: CitizenXpHistoryPlayer, windowStart: string, windowEnd: string) {
  const points = [...player.points].sort((left, right) => left.date.localeCompare(right.date));
  const first = points[0];
  const latest = points[points.length - 1];
  return {
    points,
    first,
    latest,
    gain: first && latest ? latest.xp - first.xp : 0,
    fullWindow: Boolean(first && latest && first.date <= windowStart && latest.date >= windowEnd),
  };
}

export const ManagementXpTrackingSection: React.FC = () => {
  const [data, setData] = useState<CitizenXpTrackingHistory | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [countryFilter, setCountryFilter] = useState("all");
  const [page, setPage] = useState(0);
  const [selectedPlayer, setSelectedPlayer] = useState<CitizenXpHistoryPlayer | null>(null);

  const load = useCallback(async (refresh = false) => {
    if (refresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      setData(await fetchCitizenXpTrackingHistory());
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "XP geçmişi yüklenemedi.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const windowStart = data?.dates[0] || "";
  const windowEnd = data?.dates[data.dates.length - 1] || "";
  const latestTracking = data?.tracking[data.tracking.length - 1];
  const availableCountries = useMemo(() => {
    const countries = new Map<string, string>();
    for (const player of data?.players || []) {
      if (player.countryKey && player.countryName) countries.set(player.countryKey, player.countryName);
    }
    return Array.from(countries, ([key, label]) => ({ key, label })).sort((left, right) => left.label.localeCompare(right.label, "tr"));
  }, [data]);
  const allRows = useMemo(() => (data?.players || [])
    .map((player) => ({ player, ...getPlayerStats(player, windowStart, windowEnd) }))
    .sort((left, right) => Number(right.fullWindow) - Number(left.fullWindow)
      || right.gain - left.gain
      || left.player.username.localeCompare(right.player.username, "tr")),
  [data, windowStart, windowEnd]);
  const rows = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("tr-TR");
    return allRows.filter((row) => (countryFilter === "all" || row.player.countryKey === countryFilter)
      && (!query || row.player.username.toLocaleLowerCase("tr-TR").includes(query)));
  }, [allRows, countryFilter, search]);
  const pageSize = 50;
  const pageCount = Math.ceil(rows.length / pageSize);
  const pageRows = rows.slice(page * pageSize, (page + 1) * pageSize);
  const fullWindowCount = allRows.filter((row) => row.fullWindow).length;
  const newPlayersCount = allRows.filter((row) => Boolean(row.first && row.first.date > windowStart)).length;

  useEffect(() => { setPage(0); }, [search, countryFilter]);

  const selectedStats = selectedPlayer ? getPlayerStats(selectedPlayer, windowStart, windowEnd) : null;

  return (
    <div className="space-y-4">
      <div className="mb-5 flex flex-col gap-3 border-b border-[#3282B8]/20 pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="mb-1 text-[10px] font-bold uppercase tracking-[0.2em] text-amber-300">TÜRKERA · YÖNETİM MODU</div>
          <h1 className="text-xl font-black text-white sm:text-2xl">XP Takibi</h1>
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-[#BBE1FA]/65">
            Türk topluluğundaki Türkiye, Azerbaycan ve Kamerun vatandaşlarının XP gelişimi her gün mevcut cron göreviyle kaydedilir.
          </p>
        </div>
        <button type="button" onClick={() => void load(true)} disabled={refreshing} className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-[#3282B8]/30 bg-[#182329] px-3 py-2 text-xs font-semibold text-[#BBE1FA] transition hover:border-[#3282B8]/70 hover:bg-[#1B2B34] disabled:opacity-50">
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} /> Yenile
        </button>
      </div>

      {error && <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-950/25 p-4 text-sm text-rose-200">{error}</div>}
      {loading && !data && <div className="rounded-xl border border-[#3282B8]/20 bg-[#182329] p-5 text-sm text-[#BBE1FA]/70">XP kayıtları yükleniyor…</div>}

      {data && <>
        <div className="grid gap-3 sm:grid-cols-3">
          {[
            { label: "Takip edilen oyuncu", value: data.players.length, detail: "30 günlük arşivde kaydı bulunan", icon: <Users className="h-4 w-4" /> },
            { label: "Tam 30 günlük dönem", value: fullWindowCount, detail: "Dönem başı ve sonu kayıtlı", icon: <Activity className="h-4 w-4" /> },
            { label: "Dönem içinde yeni kayıt", value: newPlayersCount, detail: "İlk kez arşivde görülen oyuncu", icon: <TrendingUp className="h-4 w-4" /> },
          ].map((card) => <div key={card.label} className="rounded-xl border border-[#3282B8]/20 bg-[#182329] p-4">
            <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-[#BBE1FA]/55">{card.label}{card.icon}</div>
            <div className="mt-2 text-xl font-black text-white">{formatNumber(card.value)}</div>
            <div className="mt-1 text-[11px] text-[#BBE1FA]/45">{card.detail}</div>
          </div>)}
        </div>

        {latestTracking && (!latestTracking.complete || latestTracking.error) && <div className="rounded-lg border border-amber-500/25 bg-amber-950/15 p-3 text-xs leading-relaxed text-amber-200">
          Son günlük kayıt eksik olabilir{latestTracking.error ? `: ${latestTracking.error}` : latestTracking.failedProfiles ? ` (${formatNumber(latestTracking.failedProfiles)} profil alınamadı)` : " (vatandaş listesi tam alınamadı)"}. Kayıtlar yenilendiğinde tekrar denenir.
        </div>}
        {!data.dates.length && <div className="rounded-lg border border-sky-500/25 bg-sky-950/15 p-3 text-xs leading-relaxed text-sky-100">
          Henüz günlük XP snapshot’ı yok. Oyuncu takibi mevcut cron görevinin bir sonraki çalışmasında başlayacak.
        </div>}

        <section className="rounded-xl border border-[#3282B8]/20 bg-[#182329]/90 p-4 shadow-lg sm:p-5">
          <div className="mb-3 flex flex-col gap-3 border-b border-[#3282B8]/10 pb-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-bold text-white">Oyuncu XP sıralaması</h2>
              <p className="mt-1 text-[11px] text-[#BBE1FA]/55">
                {data.dates.length ? `${formatDate(data.dates[0])} – ${formatDate(data.dates[data.dates.length - 1])} · ${data.totalSnapshots} günlük snapshot` : "Veri bekleniyor"}
              </p>
            </div>
            <label className="relative block">
              <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#BBE1FA]/40" />
              <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Oyuncu ara" className="w-full rounded-md border border-[#3282B8]/20 bg-[#141C21] py-1.5 pl-8 pr-2.5 text-xs text-white outline-none focus:border-[#3282B8]/60 sm:w-48" />
            </label>
          </div>

          <div className="mb-3 flex flex-wrap gap-1.5">
            {[{ key: "all", label: "Tüm ülkeler" }, ...availableCountries].map((country) => <button key={country.key} type="button" onClick={() => setCountryFilter(country.key)} className={`rounded-full border px-3 py-1.5 text-[10px] font-bold transition ${countryFilter === country.key ? "border-amber-400/40 bg-amber-950/30 text-amber-100" : "border-[#3282B8]/15 bg-[#141C21] text-[#BBE1FA]/55 hover:text-white"}`}>{country.label}</button>)}
          </div>

          <div className="max-h-[620px] overflow-auto">
            <table className="w-full min-w-[680px] text-left text-xs">
              <thead className="sticky top-0 bg-[#182329] text-[10px] uppercase text-[#BBE1FA]/45"><tr>
                <th className="pb-2">#</th><th className="pb-2">Oyuncu</th><th className="pb-2">Vatandaşlık</th><th className="pb-2">Mevcut XP</th><th className="pb-2">XP artışı</th><th className="pb-2">Kayıt aralığı</th>
              </tr></thead>
              <tbody>
                {pageRows.map((row, index) => <tr key={row.player.userId} className="border-t border-[#3282B8]/10">
                  <td className="py-2.5 pr-2 text-[#BBE1FA]/50">{page * pageSize + index + 1}</td>
                  <td className="py-2.5 font-semibold text-white"><button type="button" onClick={() => setSelectedPlayer(row.player)} className="text-left hover:text-amber-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300">{row.player.username}</button>{!row.fullWindow && <span className="ml-2 rounded bg-sky-950/50 px-1.5 py-0.5 text-[9px] text-sky-200">{row.first && row.first.date > windowStart ? "yeni kayıt" : "eksik dönem"}</span>}</td>
                  <td className="py-2.5 text-[#BBE1FA]/60">{row.player.countryName || "—"}</td>
                  <td className="py-2.5 text-[#BBE1FA]/80">{row.latest ? formatNumber(row.latest.xp) : "—"}</td>
                  <td className={`py-2.5 font-bold ${row.gain >= 0 ? "text-emerald-300" : "text-rose-300"}`}>{row.first ? `${row.gain > 0 ? "+" : ""}${formatNumber(row.gain)}` : "—"}</td>
                  <td className="py-2.5 text-[#BBE1FA]/55">{row.first && row.latest ? `${formatDate(row.first.date)} – ${formatDate(row.latest.date)}` : "—"}</td>
                </tr>)}
                {!pageRows.length && <tr><td colSpan={6} className="py-8 text-center text-[#BBE1FA]/45">{data.players.length ? "Bu filtrede oyuncu bulunamadı." : "Henüz oyuncu XP kaydı bulunmuyor."}</td></tr>}
              </tbody>
            </table>
          </div>
          {pageCount > 1 && <div className="mt-3 flex items-center justify-between border-t border-[#3282B8]/10 pt-3 text-[11px] text-[#BBE1FA]/55">
            <span>{formatNumber(rows.length)} oyuncu · {page + 1} / {pageCount}. sayfa</span>
            <div className="flex gap-2"><button type="button" disabled={page === 0} onClick={() => setPage((value) => value - 1)} className="rounded border border-[#3282B8]/20 px-2.5 py-1 disabled:opacity-40">Önceki</button><button type="button" disabled={page + 1 >= pageCount} onClick={() => setPage((value) => value + 1)} className="rounded border border-[#3282B8]/20 px-2.5 py-1 disabled:opacity-40">Sonraki</button></div>
          </div>}
          <p className="mt-3 text-[10px] leading-relaxed text-[#BBE1FA]/40">
            XP artışı ilk ve son kayıt arasındaki farktır. Başlangıç ve bitiş kayıtlarının ikisi de dönem içinde olan oyuncular tam dönem sıralamasına alınır; yeni oyuncularda bir aylık başlangıç XP’si oluşana kadar artış kayıt başlangıcından hesaplanır.
          </p>
        </section>
      </>}

      {selectedPlayer && selectedStats && <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-3 sm:p-6" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedPlayer(null); }}>
        <section role="dialog" aria-modal="true" aria-labelledby="xp-player-title" className="max-h-[92vh] w-full max-w-4xl overflow-auto rounded-2xl border border-amber-500/25 bg-[#162026] p-4 shadow-2xl sm:p-6">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div><h2 id="xp-player-title" className="text-lg font-black text-white">{selectedPlayer.username}</h2><p className="mt-1 text-xs text-[#BBE1FA]/55">{selectedPlayer.countryName} · Seviye {selectedStats.latest?.level ?? "—"}</p></div>
            <button type="button" onClick={() => setSelectedPlayer(null)} aria-label="Grafiği kapat" className="rounded-lg border border-[#3282B8]/20 p-2 text-[#BBE1FA]/70 hover:text-white"><X className="h-4 w-4" /></button>
          </div>
          <div className="mb-4 grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-[#3282B8]/15 bg-[#11191E] p-3"><div className="text-[10px] uppercase tracking-wider text-[#BBE1FA]/45">Mevcut XP</div><div className="mt-1 text-lg font-black text-white">{selectedStats.latest ? formatNumber(selectedStats.latest.xp) : "—"}</div></div>
            <div className="rounded-lg border border-[#3282B8]/15 bg-[#11191E] p-3"><div className="text-[10px] uppercase tracking-wider text-[#BBE1FA]/45">{selectedStats.fullWindow ? "Dönem başı XP" : "İlk kayıt XP"}</div><div className="mt-1 text-lg font-black text-white">{selectedStats.first ? formatNumber(selectedStats.first.xp) : "—"}</div><div className="mt-1 text-[10px] text-[#BBE1FA]/45">{selectedStats.first ? formatDate(selectedStats.first.date) : "Kayıt yok"}</div></div>
            <div className="rounded-lg border border-[#3282B8]/15 bg-[#11191E] p-3"><div className="text-[10px] uppercase tracking-wider text-[#BBE1FA]/45">{selectedStats.fullWindow ? "30 günlük artış" : "İlk kayıttan artış"}</div><div className={`mt-1 text-lg font-black ${selectedStats.gain >= 0 ? "text-emerald-300" : "text-rose-300"}`}>{selectedStats.first ? `${selectedStats.gain > 0 ? "+" : ""}${formatNumber(selectedStats.gain)}` : "—"}</div></div>
          </div>
          <div className="h-[320px] w-full rounded-lg border border-[#3282B8]/10 bg-[#11191E] p-2">
            {selectedStats.points.length > 1 ? <ResponsiveContainer width="100%" height="100%">
              <LineChart data={selectedStats.points} margin={{ top: 10, right: 12, bottom: 4, left: 4 }}>
                <CartesianGrid stroke="#9fb3c8" strokeOpacity={0.15} strokeDasharray="3 5" />
                <XAxis dataKey="date" tickFormatter={(value) => String(value).slice(5).replace("-", ".")} tick={{ fill: "#cbd5e1", fontSize: 10 }} axisLine={false} tickLine={false} minTickGap={16} />
                <YAxis tickFormatter={(value) => formatNumber(Number(value))} tick={{ fill: "#cbd5e1", fontSize: 10 }} axisLine={false} tickLine={false} width={66} />
                <Tooltip labelFormatter={(value) => `Günlük snapshot · ${formatDate(String(value))}`} formatter={(value) => [`${formatNumber(Number(value))} XP`, "Toplam XP"]} contentStyle={{ background: "#0b1419", border: "1px solid rgba(251,191,36,.35)", borderRadius: 10, color: "#fff" }} />
                <Line type="monotone" dataKey="xp" name="Toplam XP" stroke="#fbbf24" strokeWidth={2.5} dot={{ r: 3, fill: "#fbbf24" }} activeDot={{ r: 5 }} />
              </LineChart>
            </ResponsiveContainer> : <div className="flex h-full items-center justify-center text-xs text-[#BBE1FA]/55">Grafik için en az iki günlük XP kaydı gerekir.</div>}
          </div>
        </section>
      </div>}
    </div>
  );
};
