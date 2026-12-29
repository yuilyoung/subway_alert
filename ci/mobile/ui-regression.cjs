// App-level interactions with synthetic native metrics. These checks prove
// callbacks and state transitions, not pixel placement or device keyboard behavior.
"use strict";
const assert = require("node:assert/strict");

const cases = [
  "ui-search-reveal",
  "ui-weekday-targets",
  "ui-transfer-return",
  "ui-facility-shortcut",
  "ui-first-429",
];
const flatten = (value) =>
  Object.assign({}, ...[value].flat(Infinity).filter(Boolean));

function createHost() {
  const frame = { width: 320, height: 640, x: 0, y: 0 };
  const insets = { top: 24, left: 0, right: 0, bottom: 24 };
  const listeners = new Map();
  const events = [];
  let serial = 0;
  function createNodeMock(element) {
    const id = ++serial;
    // Give each mounted view a distinct position below the visible screen.
    // An arbitrary fixed scroll offset should not satisfy both reveals.
    const y = 840 + 120 * id;
    return {
      id,
      type: element.type,
      measureLayout(relativeTo, complete) {
        assert.equal(relativeTo?.type, "View");
        events.push({ type: "measure", id, y });
        complete(16, y, 288, 60);
      },
      scrollTo({ y }) {
        assert.equal(element.type, "ScrollView");
        events.push({ type: "scroll", y });
      },
    };
  }
  return {
    createNodeMock,
    events,
    safeArea: {
      SafeAreaProvider: "SafeAreaProvider",
      SafeAreaView: "SafeAreaView",
      initialWindowMetrics: { frame, insets },
      useSafeAreaInsets: () => insets,
    },
    rn: {
      useColorScheme: () => "light",
      StatusBar: "StatusBar",
      KeyboardAvoidingView: "KeyboardAvoidingView",
      Dimensions: { get: () => frame },
      useWindowDimensions: () => ({ ...frame, fontScale: 1, scale: 2 }),
      Keyboard: {
        dismiss: () => events.push({ type: "dismiss" }),
        addListener(name, handler) {
          if (!listeners.has(name)) listeners.set(name, new Set());
          const group = listeners.get(name);
          group.add(handler);
          return { remove: () => group.delete(handler) };
        },
      },
    },
    keyboardEvent(name) {
      for (const handler of listeners.get(name) || [])
        handler({
          endCoordinates: { height: name === "keyboardDidShow" ? 240 : 0 },
        });
    },
  };
}

async function exercise(name, context) {
  const {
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
  } = context;
  const search = "노선도 역명, 역번호 또는 열차번호 검색";
  const texts = () => board().findAllByType("Text").map(nodeText);
  const openCityHall = async () => {
    await fill(search, "시청역");
    await press("시청 · 201");
  };

  if (name === "ui-search-reveal") {
    const field = nodes("TextInput").find(
      (n) => n.props.accessibilityLabel === search,
    );
    assert.ok(field);
    host.events.length = 0;
    await act(async () => {
      field.props.onFocus?.();
    });
    await clock.advance(400);
    const focus = host.events.splice(0);
    await act(async () => host.keyboardEvent("keyboardDidShow"));
    await clock.advance(400);
    const keyboard = host.events.splice(0);
    await fill(search, "시청역");
    host.events.length = 0;
    await press("시청 · 201");
    // React Test Renderer doesn't generate native layout events on mount.
    // Dispatch only to the view containing the just-opened station heading.
    const heading = board()
      .findAllByType("Text")
      .find((n) => nodeText(n) === "시청역 안내");
    let panel = heading?.parent;
    while (panel && panel !== board() && !panel.props.onLayout)
      panel = panel.parent;
    if (panel && panel !== board())
      await act(async () => {
        panel.props.onLayout({
          nativeEvent: { layout: { x: 16, y: 860, width: 288, height: 480 } },
        });
      });
    await act(async () => host.keyboardEvent("keyboardDidHide"));
    await clock.advance(500);
    const selection = host.events.splice(0);
    const scroll = (events) =>
      events.some(
        (e, i) =>
          e.type === "measure" &&
          events
            .slice(i + 1)
            .some(
              (next) =>
                next.type === "scroll" &&
                Number.isFinite(next.y) &&
                Math.abs(next.y - e.y) <= 48,
            ),
      );
    checks.focusScroll = scroll(focus);
    checks.keyboardScroll = scroll(keyboard);
    checks.dismiss = selection.some((e) => e.type === "dismiss");
    checks.panelOpen = texts().some((s) => s.includes("시청역 안내"));
    checks.panelScroll = scroll(selection);
    checks.distinctTargets = focus.some(
      (f) =>
        f.type === "measure" &&
        keyboard.some((k) => k.id === f.id) &&
        selection.some((e) => e.type === "measure" && e.id !== f.id),
    );
    return {
      width: host.safeArea.initialWindowMetrics.frame.width,
      focus,
      keyboard,
      selection,
    };
  }

  if (name === "ui-weekday-targets") {
    const days = nodes("TouchableOpacity")
      .filter((n) => n.props.accessibilityRole === "checkbox")
      .map((n) => {
        const s = flatten(n.props.style);
        return {
          label: n.props.accessibilityLabel,
          width: s.minWidth ?? s.width ?? 0,
          height: s.minHeight ?? s.height ?? null,
        };
      });
    checks.sevenDays =
      days.length === 7 &&
      [..."월화수목금토일"].every((day) =>
        days.some((d) => d.label === day + "요일"),
      );
    checks.min48 =
      days.length > 0 && days.every((d) => d.width >= 48 && d.height >= 48);
    return { days };
  }

  if (name === "ui-facility-shortcut") {
    const shortcut = "도착 · 강남역 시설과 환승";
    const has = (value) => texts().some((t) => t.includes(value));
    const facilitiesOpen = () =>
      has("강남역 안내") &&
      has("화장실 인근 출구") &&
      has("갈아타기") &&
      !has("하차 태그 후 경과 시간");
    await press("삼성");
    await press("강남");
    await press(shortcut);
    checks.initialFacilities = facilitiesOpen();
    await press("요금 안내");
    checks.fareShown = has("하차 태그 후 경과 시간");
    await press("출발역과 도착역으로 돌아가기");
    host.events.length = 0;
    await press(shortcut);
    await clock.advance(400);
    checks.reopenedFacilities = facilitiesOpen();
    // The parent scrolls to the board first. The station details need
    // their own measured reveal even when this stop is already expanded.
    const selection = host.events.splice(0);
    checks.revealedAgain = selection.some(
      (e, i) =>
        e.type === "measure" &&
        selection
          .slice(i + 1)
          .some(
            (next) => next.type === "scroll" && Math.abs(next.y - e.y) <= 48,
          ),
    );
    checks.offline = calls.lookups === 0;
    return { selection };
  }

  if (name === "ui-transfer-return") {
    await openCityHall();
    await press("1호선 → 2호선");
    await press("종각 방면");
    await press("충정로 방면");
    const doors = () => texts().filter((t) => t.includes("호차"));
    const before = doors();
    checks.correctDoors =
      before.some((t) => /종각.*하차.*10호차 4번 문/.test(t)) &&
      before.some((t) => /충정로.*승차.*1호차 1번 문/.test(t));
    await press("요금 안내");
    checks.fareOpened =
      !doors().length && texts().some((t) => t.includes("같은 역 재승차"));
    await press("시설·환승");
    const after = doors();
    checks.retained =
      before.length === 2 && JSON.stringify(before) === JSON.stringify(after);
    const choices = board()
      .findAllByType("TouchableOpacity")
      .filter((n) => n.props.accessibilityState?.selected)
      .map(nodeText);
    checks.selectionsRetained = [
      "1호선 → 2호선",
      "종각 방면",
      "충정로 방면",
    ].every((text) => choices.includes(text));
    await press("2호선 → 1호선");
    checks.noReverseLeak =
      !doors().length && texts().some((t) => t.includes("칸과 문 위치 미확인"));
    return { before, after, choices };
  }

  assert.equal(name, "ui-first-429");
  await fill("열차 조회 서버 주소", origin);
  await fill("서버 API 키", "x".repeat(43));
  await press("서버 주소와 API 키 저장");
  await press("열차 정보 새로고침");
  const warnings = () =>
    board()
      .findAllByType("Text")
      .filter((n) => n.props.accessibilityRole === "alert")
      .map(nodeText);
  const first = warnings();
  checks.retryHintInBoard =
    calls.lookups === 1 &&
    first.some((t) => t.includes("429") && t.includes("30초"));
  await clock.advance(30000);
  await press("열차 정보 새로고침");
  checks.recovered =
    calls.lookups === 2 &&
    !warnings().length &&
    texts().some((t) => t.includes("0202편"));
  return { first, afterRetry: warnings() };
}

module.exports = { cases, createHost, exercise, flatten };
