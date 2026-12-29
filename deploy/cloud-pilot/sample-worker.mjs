// Local API experiment. Promotion requires an independent review of the origin,
// shared quota, cache partitioning and Cloudflare account settings.
const PATH = "/api/demo/line2";
const SAMPLE_URL = "https://sample-fixture.invalid/line2";
const MAX_SAMPLE_AGE_MS = 60_000;
const MAX_CACHE_MS = 10_000;
const MAX_BYTES = 16_384;

async function readBounded(response) {
  if (!response.ok || !response.body) throw Error("Sample unavailable");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", {fatal:true});
  let bytes = 0;
  let result = "";
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) return JSON.parse(result + decoder.decode());
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) throw Error("Sample too large");
      result += decoder.decode(value, {stream:true});
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function response(status, value) {
  return Response.json(value, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function fetchSample(origin, timeout) {
  const controller = new AbortController();
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(Error("Sample timed out"));
      }, timeout);
    });
    const read = (async () => readBounded(await origin.fetch(
      new Request(SAMPLE_URL, {redirect:"error", signal:controller.signal})
    )))();
    return await Promise.race([read, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export function createSampleHandler(now = Date.now, timeout = 1500) {
  let last = null;
  let pending = null;
  return async (request, env) => {
    const url = new URL(request.url);
    if (url.pathname !== PATH || url.search || request.method !== "GET")
      return response(404, {error:"demo route unavailable"});
    if (request.headers.has("authorization") || request.headers.has("cookie"))
      return response(400, {error:"credentials are not accepted"});
    if (!env?.SAMPLE_ORIGIN) return response(503, {error:"demo unavailable"});
    // Cache belongs to this binding and is shared only within one Worker instance.
    if (last?.origin === env.SAMPLE_ORIGIN && now() >= last.body.sampledAt && now() < last.until)
      return response(200, last.body);
    if (!pending) {
      const origin = env.SAMPLE_ORIGIN;
      const operation = (async () => {
        const value = await fetchSample(origin, timeout);
        const current = now();
        if (value?.mode !== "SAMPLE" || !Number.isSafeInteger(value.sampledAt)
          || value.sampledAt > current || current - value.sampledAt >= MAX_SAMPLE_AGE_MS
          || !Array.isArray(value.stationCodes) || value.stationCodes.length > 5
          || !value.stationCodes.every(code => typeof code === "string" && /^2[0-9]{2}$/.test(code))) {
          throw Error("Invalid sample response");
        }
        const body = {mode:"SAMPLE", line:2, sampledAt:value.sampledAt, stationCodes:value.stationCodes};
        return {origin, body, until:Math.min(current + MAX_CACHE_MS, value.sampledAt + MAX_SAMPLE_AGE_MS)};
      })();
      pending = {origin, operation};
    }
    if (pending.origin !== env.SAMPLE_ORIGIN) return response(503, {error:"demo unavailable"});
    const requestInFlight = pending;
    try {
      const fresh = await requestInFlight.operation;
      const current = now();
      if (current < fresh.body.sampledAt || current >= fresh.until) return response(503, {error:"demo unavailable"});
      last = fresh;
      return response(200, fresh.body);
    } catch {
      return response(503, {error:"demo unavailable"});
    } finally {
      if (pending === requestInFlight) pending = null;
    }
  };
}

export default {fetch:createSampleHandler()};
