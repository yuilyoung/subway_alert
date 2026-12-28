import {test} from "node:test";
import assert from "node:assert/strict";
import {createSampleHandler} from "./sample-worker.mjs";

const route = "http://127.0.0.1/api/demo/line2";
const request = (options, suffix = "") => new Request(route + suffix, options);
const ready = sampledAt => ({mode:"SAMPLE", sampledAt, stationCodes:["219", "220"]});

test("public SAMPLE caches in one isolate and concurrent cold reads coalesce", async () => {
  let time = 100_000, calls = 0;
  const handler = createSampleHandler(() => time);
  const env = {SAMPLE_ORIGIN:{fetch: async req => {
    calls++;
    assert.equal(req.url,"https://sample-fixture.invalid/line2");
    assert.equal(req.headers.has("authorization"), false);
    await new Promise(resolve => {
      setTimeout(resolve, 10);
    });
    return Response.json({...ready(time), apiKey:"not-for-clients"});
  }}};
  const results = await Promise.all(Array.from({length:8}, () => handler(request(), env)));
  assert.equal(calls, 1);
  for (const result of results) {
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await result.json(), {...ready(time), line:2});
  }
  time += 9999;
  assert.equal((await handler(request(), env)).status, 200);
  assert.equal(calls, 1);
  time++;
  assert.equal((await handler(request(), env)).status, 200);
  assert.equal(calls, 2);
});

test("binding gaps, credentials, query parameters and write requests stay off the origin", async () => {
  const handler = createSampleHandler();
  const env = {SAMPLE_ORIGIN:{fetch: () => assert.fail("origin called")}};
  assert.equal((await handler(request(), {})).status, 503);
  for (const headers of [{cookie:"test"}, {authorization:"Bearer test"}])
    assert.equal((await handler(request({headers}), env)).status, 400);
  assert.equal((await handler(request({}, "?url=https://example.com"), env)).status, 404);
  assert.equal((await handler(request({method:"POST"}), env)).status, 404);
});

test("LIVE, stale, future and oversized samples fail closed", async () => {
  const current = 100_000;
  for (const payload of [
    {...ready(current), mode:"LIVE"},
    ready(current - 60_000),
    ready(current + 1),
    {...ready(current), bytes:"a".repeat(17_000)},
    {...ready(current), stationCodes:["example.com"]},
  ]) {
    const handler = createSampleHandler(() => current);
    const env = {SAMPLE_ORIGIN:{fetch: async () => Response.json(payload)}};
    const failure = await handler(request(), env);
    assert.equal(failure.status, 503);
    assert.deepEqual(await failure.json(), {error:"demo unavailable"});
  }
});

test("hung origin times out and failure never serves an expired snapshot", async () => {
  let time = 100_000, calls = 0;
  const handler = createSampleHandler(() => time, 15);
  const env = {SAMPLE_ORIGIN:{fetch: () => {
    calls++;
    if (calls === 2) return new Promise(() => {});
    return Response.json(ready(time));
  }}};
  assert.equal((await handler(request(), env)).status, 200);
  time += 10_000;
  assert.equal((await handler(request(), env)).status, 503);
  assert.equal((await handler(request(), env)).status, 200);
  assert.equal(calls, 3);
});

test("clock rollback during an in-flight fetch cannot make a future sample visible", async () => {
  let reads = 0;
  const handler = createSampleHandler(() => reads++ ? 99_999 : 100_000);
  const env = {SAMPLE_ORIGIN:{fetch: async () => Response.json(ready(100_000))}};
  assert.equal((await handler(request(), env)).status, 503);
});
