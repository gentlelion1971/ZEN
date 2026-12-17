// Background data capabilities: weather, finance history and current
// time fetched over plain HTTPS APIs - no browser window, no API key,
// no confirmation (low-risk read-only). Sources are free public APIs:
// Open-Meteo (weather/geocoding) and Stooq (daily stock history).
// Fetch is injectable so tests and GUI validation run on fixtures.
// All code, comments and docs in this project are English only.

export type FetchJson = (url: string) => Promise<unknown>;
export type FetchText = (url: string) => Promise<string>;

const defaultFetchJson: FetchJson = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res.json();
};
const defaultFetchText: FetchText = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res.text();
};

const WEATHER_CODES: Record<number, string> = {
  0: 'clear sky', 1: 'mainly clear', 2: 'partly cloudy', 3: 'overcast',
  45: 'fog', 48: 'depositing rime fog', 51: 'light drizzle', 53: 'drizzle',
  55: 'dense drizzle', 56: 'freezing drizzle', 57: 'freezing drizzle',
  61: 'light rain', 63: 'rain', 65: 'heavy rain', 66: 'freezing rain',
  67: 'freezing rain', 71: 'light snow', 73: 'snow', 75: 'heavy snow',
  77: 'snow grains', 80: 'light rain showers', 81: 'rain showers',
  82: 'violent rain showers', 85: 'snow showers', 86: 'snow showers',
  95: 'thunderstorm', 96: 'thunderstorm with hail', 99: 'thunderstorm with hail',
};

export interface WeatherResult {
  place: string;
  latitude: number;
  longitude: number;
  timezone: string;
  current: {
    time: string;
    temperatureF: number;
    feelsLikeF: number;
    humidityPercent: number;
    condition: string;
    windMph: number;
    precipitationIn: number;
  };
  today: { highF: number; lowF: number; condition: string; precipitationChancePercent: number | null };
  hourly: Array<{ time: string; temperatureF: number; precipitationChancePercent: number | null }>;
  source: string;
  summary: string;
}

/** Resolve a place name or US ZIP to coordinates. Open-Meteo geocoding
 *  does not resolve US ZIP codes (verified 2026-12-17: "19066" returns
 *  no results), so ZIPs go through the free Zippopotam API first. */
export async function geocodePlace(place: string, fetchJson: FetchJson = defaultFetchJson) {
  const query = place.trim();
  if (!query) throw new Error('Place must not be empty.');
  const zip = query.match(/\b(\d{5})(?:-\d{4})?\b/)?.[1];
  if (zip) {
    try {
      const data = await fetchJson(`${process.env.ZEN_ZIPPOPOTAM_BASE || 'https://api.zippopotam.us'}/us/${zip}`) as {
        places?: Array<Record<string, unknown>>;
      };
      const hit = data.places?.[0];
      if (hit) {
        return {
          place: [hit['place name'], hit['state abbreviation'], zip].filter(Boolean).join(', '),
          latitude: Number(hit.latitude),
          longitude: Number(hit.longitude),
          timezone: 'auto',
        };
      }
    } catch { /* fall through to name geocoding */ }
  }
  const url = (process.env.ZEN_OPEN_METEO_GEO_BASE || 'https://geocoding-api.open-meteo.com') + '/v1/search?count=5&language=en&format=json&name='
    + encodeURIComponent(query);
  const data = await fetchJson(url) as { results?: Array<Record<string, unknown>> };
  const hit = data.results?.[0];
  if (!hit) throw new Error(`No place found for "${query}". Try a city name or ZIP code.`);
  const label = [hit.name, hit.admin1, hit.country_code].filter(Boolean).join(', ');
  return {
    place: label,
    latitude: Number(hit.latitude),
    longitude: Number(hit.longitude),
    timezone: String(hit.timezone ?? 'auto'),
  };
}

export async function fetchWeather(place: string, fetchJson: FetchJson = defaultFetchJson): Promise<WeatherResult> {
  const geo = await geocodePlace(place, fetchJson);
  const url = (process.env.ZEN_OPEN_METEO_BASE || 'https://api.open-meteo.com') + '/v1/forecast'
    + `?latitude=${geo.latitude}&longitude=${geo.longitude}`
    + '&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m'
    + '&hourly=temperature_2m,precipitation_probability'
    + '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max'
    + '&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch'
    + '&timezone=auto&forecast_days=2';
  const data = await fetchJson(url) as Record<string, any>;
  const current = data.current ?? {};
  const daily = data.daily ?? {};
  const hourlyTimes: string[] = data.hourly?.time ?? [];
  const nowHour = String(current.time ?? '').slice(0, 13);
  const start = Math.max(0, hourlyTimes.findIndex((t) => t.slice(0, 13) >= nowHour));
  const hourly = hourlyTimes.slice(start, start + 12).map((time, i) => ({
    time,
    temperatureF: data.hourly.temperature_2m[start + i],
    precipitationChancePercent: data.hourly.precipitation_probability?.[start + i] ?? null,
  }));
  const condition = WEATHER_CODES[Number(current.weather_code)] ?? 'unknown conditions';
  const result: WeatherResult = {
    place: geo.place,
    latitude: geo.latitude,
    longitude: geo.longitude,
    timezone: String(data.timezone ?? geo.timezone),
    current: {
      time: String(current.time ?? ''),
      temperatureF: current.temperature_2m,
      feelsLikeF: current.apparent_temperature,
      humidityPercent: current.relative_humidity_2m,
      condition,
      windMph: current.wind_speed_10m,
      precipitationIn: current.precipitation,
    },
    today: {
      highF: daily.temperature_2m_max?.[0],
      lowF: daily.temperature_2m_min?.[0],
      condition: WEATHER_CODES[Number(daily.weather_code?.[0])] ?? condition,
      precipitationChancePercent: daily.precipitation_probability_max?.[0] ?? null,
    },
    hourly,
    source: 'Open-Meteo (open-meteo.com), fetched in the background',
    summary: '',
  };
  result.summary = `Weather in ${result.place}: ${condition}, ${result.current.temperatureF}°F `
    + `(feels like ${result.current.feelsLikeF}°F), humidity ${result.current.humidityPercent}%, `
    + `wind ${result.current.windMph} mph. Today high ${result.today.highF}°F / low ${result.today.lowF}°F`
    + (result.today.precipitationChancePercent !== null
      ? `, precipitation chance ${result.today.precipitationChancePercent}%.` : '.');
  return result;
}

export interface FinanceResult {
  symbol: string;
  points: Array<{ date: string; close: number }>;
  firstClose: number;
  lastClose: number;
  changePercent: number;
  high: number;
  low: number;
  chart: { type: 'line'; title: string; labels: string[]; datasets: Array<{ label: string; data: number[] }> };
  source: string;
  summary: string;
}

/** Daily close history from Stooq's free CSV endpoint. Symbol like NVDA. */
export async function fetchFinanceHistory(
  symbol: string,
  months = 6,
  fetchText: FetchText = defaultFetchText,
  now = new Date(),
): Promise<FinanceResult> {
  const clean = symbol.trim().toUpperCase().replace(/[^A-Z0-9.\-]/g, '');
  if (!clean) throw new Error('Symbol must not be empty.');
  const stooqSymbol = clean.includes('.') ? clean.toLowerCase() : `${clean.toLowerCase()}.us`;
  const csv = await fetchText(`https://stooq.com/q/d/l/?s=${encodeURIComponent(stooqSymbol)}&i=d`);
  const rows = csv.trim().split(/\r?\n/).slice(1)
    .map((line) => line.split(','))
    .filter((cols) => cols.length >= 5 && /^\d{4}-\d{2}-\d{2}$/.test(cols[0]) && Number.isFinite(Number(cols[4])))
    .map((cols) => ({ date: cols[0], close: Number(cols[4]) }));
  if (!rows.length) throw new Error(`No price history found for symbol "${clean}". Check the ticker symbol.`);
  const boundedMonths = Math.min(60, Math.max(1, Math.round(months) || 6));
  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - boundedMonths);
  const cutoffIso = cutoff.toISOString().slice(0, 10);
  const windowed = rows.filter((r) => r.date >= cutoffIso);
  const points = windowed.length >= 2 ? windowed : rows.slice(-2);
  // Downsample to at most ~60 plotted points; table keeps first/last.
  const step = Math.max(1, Math.ceil(points.length / 60));
  const plotted = points.filter((_, i) => i % step === 0 || i === points.length - 1);
  const firstClose = points[0].close;
  const lastClose = points[points.length - 1].close;
  const changePercent = Math.round(((lastClose - firstClose) / firstClose) * 1000) / 10;
  return {
    symbol: clean,
    points,
    firstClose,
    lastClose,
    changePercent,
    high: Math.max(...points.map((p) => p.close)),
    low: Math.min(...points.map((p) => p.close)),
    chart: {
      type: 'line',
      title: `${clean} close, last ${boundedMonths} months`,
      labels: plotted.map((p) => p.date),
      datasets: [{ label: `${clean} close ($)`, data: plotted.map((p) => p.close) }],
    },
    source: 'Stooq daily history (stooq.com), fetched in the background',
    summary: `${clean}: $${firstClose} on ${points[0].date} to $${lastClose} on `
      + `${points[points.length - 1].date} (${changePercent >= 0 ? '+' : ''}${changePercent}%), `
      + `range $${Math.min(...points.map((p) => p.close))}-$${Math.max(...points.map((p) => p.close))} `
      + `over ${points.length} trading days. Plot the chart object as a \`\`\`chart block and show the same numbers as a table.`,
  };
}

export function currentTimeInfo(timezone?: string, now = new Date()) {
  const tz = timezone?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const formatted = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, dateStyle: 'full', timeStyle: 'long',
  }).format(now);
  return {
    iso: now.toISOString(),
    timezone: tz,
    formatted,
    summary: `Current time: ${formatted} (${tz}).`,
  };
}
