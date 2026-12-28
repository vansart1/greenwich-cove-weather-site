// Riverside YC wind history.
//
// The station's public feed only has current conditions and sends no CORS
// header, so the page can't read it directly and there is no history to ask
// for. A cron trigger saves a reading every 10 minutes; GET /api/wind returns
// the last 24 hours. The station reports a 10-minute average and a 10-minute
// peak, so sampling every 10 minutes doesn't miss gusts.

const FEED =
  "https://www.weatherlink.com/embeddablePage/summaryData/ac8c9c98f194468080ad343452df8478";

// Each wind reading carries two numbers: `value` is always raw mph, while
// `convertedValue` is in the unit named by `unitLabel`. Use the labelled one.
const TO_KT = { knots: 1, mph: 1 / 1.15078 };

const CACHE_SEC = 60;

export function parseReading(feed) {
  const sensors = {};
  for (const s of feed.currConditionValues || []) sensors[s.sensorDataName] = s;

  const knots = (name) => {
    const s = sensors[name];
    if (!s) throw new Error(`feed has no "${name}"`);
    const factor = TO_KT[s.unitLabel];
    if (!factor) throw new Error(`unexpected wind unit "${s.unitLabel}"`);
    const kt = parseFloat(s.convertedValue) * factor;
    if (!(kt >= 0 && kt < 200)) throw new Error(`bad "${name}": ${s.convertedValue}`);
    return Math.round(kt * 10) / 10;
  };

  if (!(feed.lastReceived > 0)) throw new Error("feed has no lastReceived");
  const dir = sensors["Wind Direction"]?.value;
  return {
    obsTime: Math.round(feed.lastReceived / 1000),
    avgKt: knots("10 Min Avg Wind Speed"),
    gustKt: knots("10 Min High Wind Speed"),
    dirDeg: typeof dir === "number" && dir >= 0 && dir <= 360 ? Math.round(dir) % 360 : null,
  };
}

// Cron handler. A station that has stopped reporting repeats its last
// obs_time, which OR IGNORE drops, so an outage shows up as a gap.
export async function recordWind(env) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 5000));
    try {
      const res = await fetch(FEED, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`WeatherLink returned ${res.status}`);
      const r = parseReading(await res.json());
      await env.WIND_DB.prepare(
        "INSERT OR IGNORE INTO ryc_wind (obs_time, avg_kt, gust_kt, dir_deg) VALUES (?, ?, ?, ?)",
      ).bind(r.obsTime, r.avgKt, r.gustKt, r.dirDeg).run();
      return;
    } catch (e) {
      lastErr = e;
    }
  }
  // Throwing marks the cron run as failed in the Cloudflare dashboard.
  throw new Error(`wind reading not saved: ${lastErr.message}`);
}

export async function handleWind(request, env, ctx) {
  // Fixed key: ignores query strings, so repeat visits can't be used to run up
  // database reads.
  const key = new Request(new URL("/api/wind", request.url));
  const hit = await caches.default.match(key);
  if (hit) return hit;

  let results;
  try {
    const since = Math.floor(Date.now() / 1000) - 24 * 3600;
    ({ results } = await env.WIND_DB.prepare(
      "SELECT obs_time, avg_kt, gust_kt, dir_deg FROM ryc_wind WHERE obs_time >= ? ORDER BY obs_time",
    ).bind(since).all());
  } catch (e) {
    console.log("wind query failed:", e.message);
    return Response.json({ error: "wind history unavailable" }, { status: 503 });
  }

  const res = Response.json(
    { readings: results.map((r) => [r.obs_time, r.avg_kt, r.gust_kt, r.dir_deg]) },
    { headers: { "Cache-Control": `public, max-age=${CACHE_SEC}` } },
  );
  ctx.waitUntil(caches.default.put(key, res.clone()));
  return res;
}
