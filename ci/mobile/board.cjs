/**
 * Usage: node ci/mobile/board.cjs /path/to/repository [case] > report.jsonl
 * Requires react + react-test-renderer 19.1.0 beside this harness and Babel
 * from the app's npm ci (or set MOBILE_DEPS_DIR to another installed mobile/).
 * No phone, real API, credential, native service or network access is needed.
 * stdout contains one JSON object per case. Exit 1 means a failed check.
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const ui = require("./ui-regression.cjs");
const { createRequire } = require("node:module");
const root = path.resolve(__dirname, "..");
const renderDeps = createRequire(
  path.join(process.env.RENDER_DIR || __dirname, "package.json"),
);
const React = renderDeps("react");
const { act } = React;
const Renderer = renderDeps("react-test-renderer");
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
process.env.TZ = "Asia/Seoul";
if (!process.argv[2]) throw Error("Pass the repository root as argv[2].");
const mobile = path.resolve(process.argv[2], "mobile");
const depDir =
  process.env.MOBILE_DEPS_DIR ||
  (fs.existsSync(path.join(mobile, "node_modules/@babel/core"))
    ? mobile
    : path.join(root, "main/mobile"));
const deps = createRequire(path.resolve(depDir, "package.json"));
const babel = deps("@babel/core");
const plugins = [
  deps("@babel/plugin-transform-react-jsx"),
  deps("@babel/plugin-transform-modules-commonjs"),
];
const compiled = new Map();
const origin = "https://fixture.invalid";
const serverTime = Date.parse("2026-12-21T08:00:00+09:00");
const registerLabel = "선택 열차로 시험 감시 시작";
const fixtures = [
  "conflict",
  "stale-first",
  "branch-identity",
  "branch-guard",
  "junction-guard",
  "expiry",
  "manual-permission",
  "history",
  "off-window",
  "fresh-refresh",
  "regressed-refresh",
  ...ui.cases,
]
  .filter((name) => !process.argv[3] || process.argv[3] === name)
  .map((name) => ({ name, mode: "SAMPLE", fresh: true, ageMs: 10000 }));
// Only app-owned timers use this clock. React's scheduler and act stay real.
function createClock(start) {
  let now = start,
    serial = 0;
  const jobs = new Map(),
    fired = [];
  class PhoneDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return now;
    }
  }
  function schedule(repeat) {
    return (fn, delay, ...args) => {
      const ms = Math.max(1, Math.trunc(delay) || 1);
      jobs.set(++serial, { at: now + ms, repeat, ms, run: () => fn(...args) });
      return serial;
    };
  }
  async function advance(ms) {
    const end = now + ms;
    while (true) {
      const job = [...jobs.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!job || job[1].at > end) break;
      const [id, timer] = job;
      now = timer.at;
      if (timer.repeat) timer.at += timer.ms;
      else jobs.delete(id);
      fired.push({
        kind: timer.repeat ? "interval" : "timeout",
        elapsedMs: now - start,
      });
      assert.ok(fired.length < 1000, "Too many timer callbacks");
      await act(async () => {
        await timer.run();
      });
    }
    now = end;
  }
  const clear = (id) => jobs.delete(id);
  return {
    globals: {
      Date: PhoneDate,
      setTimeout: schedule(false),
      setInterval: schedule(true),
      clearTimeout: clear,
      clearInterval: clear,
      requestAnimationFrame: (cb) => schedule(false)(() => cb(now), 16),
      cancelAnimationFrame: clear,
    },
    elapsed: () => now - start,
    advance,
    fired,
  };
}

// Fresh ES/CJS app modules per scenario. No app module or React hook is stubbed.
function loadApp(native, clock) {
  const cache = new Map();
  function load(filename) {
    assert.ok(
      filename.startsWith(mobile + path.sep) && filename.endsWith(".js"),
    );
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    function localRequire(name) {
      if (name === "react") return React;
      if (Object.hasOwn(native, name)) return native[name];
      if (!name.startsWith(".")) throw Error("Unexpected dependency " + name);
      return load(createRequire(filename).resolve(name));
    }
    if (!compiled.has(filename)) {
      const { code } = babel.transformSync(fs.readFileSync(filename, "utf8"), {
        plugins,
        configFile: false,
        babelrc: false,
        filename,
      });
      compiled.set(
        filename,
        new Function(
          "module",
          "exports",
          "require",
          "__DEV__",
          ...Object.keys(clock.globals),
          code,
        ),
      );
    }
    compiled.get(filename)(
      module,
      module.exports,
      localRequire,
      false,
      ...Object.values(clock.globals),
    );
    return module.exports;
  }
  return load(path.join(mobile, "App.js")).default;
}

function makeNative(fixture) {
  const calls = { lookups: 0, token: 0, post: 0, status: 0, cancel: 0 };
  const alerts = [],
    storage = new Map();
  const train = {
    lineId: "2",
    trainId: "0202",
    station: "삼성",
    direction: "INNER",
    state: "ARRIVED",
    express: false,
    fresh: fixture.fresh,
    observedAt: new Date(serverTime - fixture.ageMs).toISOString(),
  };
  const get = async (key) => storage.get(key) ?? null;
  const put = async (key, value) => {
    storage.set(key, value);
  };
  const reply = (body) => ({ ok: true, status: 200, json: async () => body });
  const id = "32e00201-67b3-4a5c-a77b-2ef0c2af1e4e";
  const paused = fixture.name === "paused";
  const session = {
    mode: "TEST",
    id,
    status: "TRACKING",
    expiresAt: new Date(
      serverTime + (fixture.name === "expired" ? 2000 : 7200000),
    ).toISOString(),
    pollStatus: paused ? "DAILY_LIMIT" : "NOT_POLLED",
    deliveryStatus: "NONE",
    fcmAvailable: !paused,
  };
  async function fetch(url, request) {
    const method = request.method || "GET";
    if (url === origin + "/api/live/trains?line=2" && method === "GET") {
      calls.lookups++;
      if (fixture.name === "ui-first-429" && calls.lookups === 1)
        return {
          ok: false,
          status: 429,
          headers: {
            get: (name) => (name.toLowerCase() === "retry-after" ? "30" : null),
          },
        };
      let rows = [train];
      const second = calls.lookups === 2;
      const at = (station) => ({ ...train, station });
      if (fixture.name === "conflict") rows = [train, at("선릉")];
      if (fixture.name === "stale-first")
        rows = [
          {
            ...train,
            station: "삼성",
            observedAt: new Date(serverTime - 62000).toISOString(),
            fresh: false,
          },
          at("선릉"),
        ];
      if (fixture.name === "branch-identity" && second)
        rows = [
          {
            ...at("신답"),
            observedAt: new Date(serverTime - 5000).toISOString(),
          },
        ];
      if (fixture.name === "branch-guard") rows = [at("신답")];
      if (fixture.name === "junction-guard") rows = [at("신도림")];
      if (fixture.name === "fresh-refresh" && second)
        rows = [
          {
            ...at("역삼"),
            observedAt: new Date(serverTime - 5000).toISOString(),
          },
        ];
      if (fixture.name === "regressed-refresh" && second)
        rows = [
          {
            ...at("역삼"),
            observedAt: new Date(serverTime - 55000).toISOString(),
          },
        ];
      if (fixture.name === "history" && second)
        return { ok: false, status: 429, headers: { get: () => "30" } };
      if (fixture.name === "off-window")
        rows = ["0101", "0102", "0103", "0202"].map((trainId) => ({
          ...train,
          trainId,
        }));
      return reply({
        mode: fixture.mode,
        checkedAtMs: serverTime,
        trains: rows,
        warning: "",
      });
    }
    const sessions = origin + "/api/monitor-sessions";
    if (url === sessions && method === "POST") {
      calls.post++;
      const body = JSON.parse(request.body);
      assert.equal(body.mode, "TEST");
      assert.equal(body.trainId, "0202");
      assert.equal(body.previousStation, "선릉");
      assert.equal(body.destinationStation, "역삼");
      return reply({
        ...session,
        sessionToken: request.headers["X-Session-Token"],
      });
    }
    if (
      fixture.name === "manual-permission" &&
      url === sessions + "/" + id + "/test" &&
      method === "POST"
    ) {
      calls.manual = (calls.manual || 0) + 1;
      return reply({ ...session, deliveryStatus: "FCM_ACCEPTED" });
    }
    if (url === sessions + "/" + id && method === "GET") {
      calls.status++;
      return reply({
        ...session,
        status: fixture.name === "expired" ? "EXPIRED" : "TRACKING",
        pollStatus: paused ? "DAILY_LIMIT" : "SAMPLE_PARTIAL",
      });
    }
    if (url === sessions + "/" + id && method === "DELETE") {
      calls.cancel++;
      return reply({ ...session, status: "CANCELLED" });
    }
    throw Error("Unexpected mock request");
  }
  const hosts = [
    "SafeAreaView",
    "ScrollView",
    "Text",
    "TextInput",
    "TouchableOpacity",
    "View",
    "ActivityIndicator",
  ];
  const listen = () => ({ remove() {} });
  const host = ui.createHost();
  const native = {
    "react-native-safe-area-context": host.safeArea,
    "react-native": {
      ...host.rn,
      ...Object.fromEntries(hosts.map((s) => [s, s])),
      Platform: { OS: "android", Version: 34 },
      StyleSheet: { create: (styles) => styles, flatten: ui.flatten },
      AppState: { addEventListener: listen },
      Alert: {
        alert: (title, body, actions) => alerts.push({ title, body, actions }),
      },
    },
    "expo-notifications": {
      setNotificationHandler() {},
      addPushTokenListener: listen,
      AndroidImportance: { HIGH: 6, NONE: 2, UNKNOWN: 0 },
      AndroidNotificationVisibility: { PRIVATE: 2 },
      getNotificationChannelAsync: async () => ({
        importance: fixture.name === "channel-off" ? 2 : 6,
      }),
      setNotificationChannelAsync: async () => {},
      getPermissionsAsync: async () => ({ granted: true }),
      getDevicePushTokenAsync: async () => {
        calls.token++;
        return { type: "android", data: "local-fixture" };
      },
    },
    "expo-location": { hasStartedLocationUpdatesAsync: async () => false },
    "expo-task-manager": { defineTask() {} },
    "@react-native-async-storage/async-storage": { getItem: get, setItem: put },
    "expo-secure-store": {
      getItemAsync: get,
      setItemAsync: put,
      deleteItemAsync: async (key) => {
        storage.delete(key);
      },
    },
    "expo-crypto": {
      randomUUID: () => id,
      getRandomBytesAsync: async (n) => new Uint8Array(n),
    },
    "expo/fetch": { fetch },
  };
  return { native, calls, alerts, host };
}

const nodeText = (node) =>
  typeof node === "string" ? node : node.children.map(nodeText).join("");
async function run(fixture) {
  const clock = createClock(serverTime + (fixture.skewMs || 0));
  const { native, calls, alerts, host } = makeNative(fixture);
  const settings = { granted: false, importance: 6, prompts: 0 };
  if (fixture.name === "manual-permission") {
    Object.assign(native["expo-notifications"], {
      getPermissionsAsync: async () => ({ granted: settings.granted }),
      requestPermissionsAsync: async () => {
        settings.prompts++;
        settings.granted = true;
        return { granted: true };
      },
      getNotificationChannelAsync: async (id) => {
        assert.equal(id, "subway-alerts");
        if (settings.failRead) throw Error("channel read failed");
        return { importance: settings.importance };
      },
    });
  }
  const App = loadApp(native, clock);
  let view;
  const screens = [],
    checks = {};
  const nodes = (type) => view.root.findAllByType(type);
  const lookup = (label) =>
    nodes("TouchableOpacity").find((n) => nodeText(n).startsWith(label));
  async function press(label) {
    const button = lookup(label);
    assert.ok(button, "Missing button " + label);
    assert.ok(!button.props.disabled, "Button disabled " + label);
    await act(async () => {
      await button.props.onPress();
    });
  }
  async function fill(label, value) {
    const input = nodes("TextInput").find(
      (n) => n.props.accessibilityLabel === label,
    );
    assert.ok(
      input && input.props.editable !== false,
      "Input unavailable " + label,
    );
    await act(async () => {
      input.props.onChangeText(value);
    });
  }
  const board = () => view.root.findByProps({ testID: "line-board" });
  function dump(step) {
    const texts = board().findAllByType("Text").map(nodeText);
    const observed = texts.filter((t) =>
      /관심|미확인|다음 역|최근 관측|오래된 관측|이전 조회|시각 미확인|내선 .*편|건은 역 위치|지선 분기/.test(
        t,
      ),
    );
    const selected = board()
      .findAllByType("TouchableOpacity")
      .filter(
        (x) =>
          x.props.accessibilityState?.selected && nodeText(x).includes("편"),
      ).length;
    const result = {
      step,
      observed,
      selected,
      disabled: !!lookup(registerLabel)?.props.disabled,
    };
    screens.push(result);
    return result;
  }
  try {
    await act(async () => {
      view = Renderer.create(React.createElement(App), {
        createNodeMock: host.createNodeMock,
      });
    });
    if (ui.cases.includes(fixture.name)) {
      const details = await ui.exercise(fixture.name, {
        act,
        board,
        calls,
        checks,
        clock,
        fill,
        host,
        nodes,
        nodeText,
        origin,
        press,
      });
      checks.noTokenOrPost = calls.token === 0 && calls.post === 0;
      return {
        case: fixture.name,
        pass: Object.values(checks).every(Boolean),
        checks,
        calls,
        details,
      };
    }
    await fill("열차 조회 서버 주소", origin);
    await fill("서버 API 키", "x".repeat(43));
    await press("서버 주소와 API 키 저장");
    await press("2호선 열차 조회");
    const name = fixture.name;
    if (name === "off-window") await press("0202 열차");
    else if (name === "stale-first") {
      const candidates = board()
        .findAllByType("TouchableOpacity")
        .filter((x) => nodeText(x).includes("0202편"));
      await act(async () => {
        await candidates.at(-1).props.onPress();
      });
    } else await press("내선 0202편");
    const selected = dump("selected");
    checks.exactSelection = selected.selected === 1;
    if (name === "off-window") {
      await press("관심 열차 보기");
      checks.visibleAfterJump = dump("jump").selected === 1;
    }
    if (name === "manual-permission") {
      await fill("시험 이전역", "선릉");
      await fill("시험 도착역", "역삼");
      await press(registerLabel);
      const confirm = alerts
        .at(-1)
        ?.actions?.find((a) => a.text === "시험 시작");
      assert.ok(confirm);
      await act(async () => {
        await confirm.onPress();
      });
      checks.initialPrompt = settings.prompts === 1 && calls.post === 1;
      const has = (text) =>
        nodes("Text").some((n) => nodeText(n).includes(text));
      async function blocked(reason) {
        const before = calls.manual || 0;
        await press("시험 알림 보내기");
        return (
          (calls.manual || 0) === before &&
          has(reason) &&
          has("수동 시험 알림을 요청하지 않았습니다") &&
          has("시험 등록됨") &&
          !calls.cancel
        );
      }
      settings.granted = false;
      checks.revoked = await blocked("Android 알림 권한이 필요합니다");
      await press("상태 새로고침");
      checks.canRead = calls.status === 1 && has("공개 샘플 일부 조회됨");
      settings.granted = true;
      settings.importance = native["expo-notifications"].AndroidImportance.NONE;
      checks.channelOff = await blocked("Android 설정에서 시험 알림 채널");
      settings.importance = 6;
      settings.failRead = true;
      checks.unavailable = await blocked("기기 알림 설정을 확인할 수 없습니다");
      settings.failRead = false;
      const before = calls.manual || 0;
      await press("시험 알림 보내기");
      checks.recovered =
        calls.manual === before + 1 && has("기기 수신은 미확인");
      settings.granted = false;
      await press("시험 감시 종료");
      checks.cancelled = calls.cancel === 1 && !!lookup(registerLabel);
      checks.noNewPromptOrToken = settings.prompts === 1 && calls.token === 1;
      return {
        case: name,
        pass: Object.values(checks).every(Boolean),
        checks,
        calls,
      };
    }
    if (name === "conflict") {
      checks.noIncorrectLocation = !selected.observed.some((t) =>
        t.startsWith("관심 열차 보기"),
      );
      checks.conflictingRegistrationBlocked = selected.disabled === true;
      if (!selected.disabled) {
        await fill("시험 이전역", "선릉");
        await fill("시험 도착역", "역삼");
        await press(registerLabel);
        const button = alerts
          .at(-1)
          ?.actions?.find((a) => a.text === "시험 시작");
        if (button)
          await act(async () => {
            await button.onPress();
          });
      }
    }
    if (name === "stale-first")
      checks.preferFresh = selected.observed.some((t) =>
        t.includes("관심 열차 보기 · 선릉역"),
      );
    if (name === "branch-guard" || name === "junction-guard")
      checks.noAdjacency = !selected.observed.some((t) =>
        t.includes("본선 기준 다음 역"),
      );
    if (name === "expiry") {
      await clock.advance(50000);
      const edge = dump("age60000");
      checks.freshThrough60 =
        edge.observed.some((t) => t.includes("본선 기준 다음 역")) &&
        !edge.disabled;
      await clock.advance(1);
      const past = dump("age60001");
      checks.staleAfter60 =
        !past.observed.some((t) => t.includes("본선 기준 다음 역")) &&
        past.disabled;
    }
    if (
      [
        "fresh-refresh",
        "branch-identity",
        "history",
        "regressed-refresh",
      ].includes(name)
    ) {
      await press("열차 정보 새로고침");
      const updated = dump("refresh");
      if (name === "history")
        checks.noOldClaim =
          updated.disabled &&
          !updated.observed.some((t) => t.includes("본선 기준 다음 역"));
      if (name === "branch-identity")
        checks.noBranchJump = !updated.observed.some((t) =>
          t.includes("관심 열차 보기 · 신답역"),
        );
      if (name === "regressed-refresh")
        checks.noRegressedJump = !updated.observed.some((t) =>
          t.includes("관심 열차 보기 · 역삼역"),
        );
      if (name === "fresh-refresh")
        checks.freshMoved = updated.observed.some((t) =>
          t.includes("관심 열차 보기 · 역삼역"),
        );
    }
    checks.noTokenOrPost = calls.token === 0 && calls.post === 0;
    return {
      case: fixture.name,
      pass: Object.values(checks).every(Boolean),
      checks,
      calls,
      fixture,
      timers: clock.fired,
      screens,
    };
  } finally {
    if (view)
      await act(async () => {
        view.unmount();
      });
  }
}

(async () => {
  assert.ok(fixtures.length, "Unknown board fixture");
  for (const fixture of fixtures) {
    const result = await run(fixture);
    console.log(JSON.stringify(result));
    if (!result.pass) process.exitCode = 1;
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 2;
});
