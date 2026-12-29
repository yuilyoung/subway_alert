const { test } = require("node:test");
const assert = require("node:assert/strict");
const { palettes } = require("../src/uiTheme");

// WCAG 2.2 relative luminance, opaque sRGB. Unsupported alpha or color formats
// must not silently be compared against an assumed white background.
function luminance(hex) {
  assert.match(hex, /^#[0-9a-f]{6}$/i);
  const [r, g, b] = [1, 3, 5].map((start) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

test("WCAG reference colors and threshold decisions use unrounded ratios", () => {
  assert.equal(contrast("#000000", "#ffffff"), 21);
  assert.equal(contrast("#FFFFFF", "#ffffff"), 1);
  const near = contrast("#777777", "#ffffff");
  assert.equal(near.toFixed(1), "4.5");
  assert.ok(near < 4.5 && contrast("#ffffff", "#767676") > 4.5);
  assert.throws(() => contrast("#FFFFFF80", "#000000"));
});

// Manual foreground/surface inventory from the named components. Update when
// changing their styles or parent surfaces. A token test cannot detect new JSX,
// transient opacity, compositing, system dialogs or device-specific rendering.
// Text includes placeholders and large titles at the stricter normal text
// threshold. UI covers outlines, route markers and selected-state indicators.
const screens = {
  // App.js Journey and Btn. TextInput sits on bg inside a paper card.
  Journey: {
    text: [
      "ink/bg",
      "sub/bg",
      "danger/bg",
      "accent/bg",
      "ink/soft",
      "headerSub/header",
      "onHeader/header",
      "warning/warningSurface",
      "ink/paper",
      "sub/paper",
      "accent/paper",
      "warning/paper",
      "ink/tint",
      "accent/tint",
      "paper/accent",
    ],
    ui: [
      "outline/bg",
      "outline/soft",
      "outline/paper",
      "rail/paper",
      "rail/tint",
      "accent/bg",
      "accent/paper",
      "accent/tint",
    ],
  },
  // FavoritePanel.js. Unchecked days have an outline, selected days use accent.
  FavoritePanel: {
    text: [
      "ink/bg",
      "ink/paper",
      "sub/paper",
      "warning/paper",
      "paper/accent",
      "danger/paper",
      "accent/tint",
    ],
    ui: ["outline/paper", "accent/paper", "danger/paper"],
  },
  // LineBoard.js Action, StationRow and Observation, including stale data.
  LineBoard: {
    text: [
      "headerSub/header",
      "onHeader/header",
      "ink/paper",
      "sub/paper",
      "danger/paper",
      "warning/paper",
      "accent/paper",
      "lineInk/lineTint",
      "ink/tint",
      "sub/tint",
      "accent/tint",
      "warning/tint",
      "ink/soft",
      "sub/soft",
      "paper/accent",
    ],
    ui: [
      "rail/paper",
      "outline/soft",
      "outline/paper",
      "accent/soft",
      "accent/paper",
      "accent/tint",
    ],
  },
  // LineBoard.js StationPanel. Fare input and transfer/amenity cards are
  // paper inside tint. The input boundary is compared with both surfaces.
  StationPanel: {
    text: [
      "ink/tint",
      "sub/tint",
      "warning/tint",
      "accent/tint",
      "ink/paper",
      "sub/paper",
      "ink/soft",
      "paper/accent",
    ],
    ui: ["outline/paper", "outline/tint", "accent/soft", "accent/tint"],
  },
  // LiveTrains.js. The results wrapper has no fill, inheriting Journey.bg.
  LiveTrains: {
    text: [
      "ink/bg",
      "sub/bg",
      "warning/bg",
      "ink/paper",
      "sub/paper",
      "danger/paper",
      "warning/paper",
      "ink/tint",
      "sub/tint",
      "warning/tint",
      "accent/tint",
      "paper/accent",
    ],
    ui: [
      "outline/paper",
      "outline/bg",
      "accent/bg",
      "accent/paper",
      "accent/tint",
    ],
  },
  MonitorPanel: {
    text: [
      "ink/paper",
      "sub/paper",
      "warning/paper",
      "danger/paper",
      "paper/accent",
      "accent/tint",
    ],
    ui: ["outline/paper", "accent/paper"],
  },
};

function measure(palette, pair) {
  const [foreground, background] = pair.split("/");
  const ratio = contrast(palette[foreground], palette[background]);
  return { ratio, label: pair + "=" + ratio.toFixed(3) };
}

for (const mode of ["light", "dark"]) {
  const palette = palettes[mode];
  for (const [screen, roles] of Object.entries(screens)) {
    test(mode + " " + screen + " text and meaningful UI contrast", (t) => {
      for (const [kind, minimum] of [
        ["text", 4.5],
        ["ui", 3],
      ]) {
        const readings = roles[kind].map((pair) => measure(palette, pair));
        const failures = readings.filter((r) => r.ratio < minimum);
        const report = readings.map((r) => r.label).join(" ");
        t.diagnostic(`${mode} ${screen} ${kind} >= ${minimum} | ${report}`);
        assert.deepEqual(
          failures.map((r) => r.label),
          [],
          `${mode} ${screen} ${kind} below ${minimum}`,
        );
      }
    });
  }

  test(
    mode +
      " supplemental contrast readings for inactive and redundant surfaces",
    (t) => {
      // Inactive inputs and controls are exempt under SC 1.4.3 and 1.4.11.
      // Low-contrast card dividers and secondary fills must not become the sole
      // identifier of an action or state. Their visible labels, selected borders
      // or contrast with the active choice are checked above.
      const optional = {
        inactive: ["disabledText/disabled", "sub/disabled"],
        separator: ["edge/bg", "edge/paper", "edge/tint"],
        panelFill: ["header/bg", "paper/bg", "lineTint/paper", "lineTint/tint"],
        secondaryFill: ["soft/paper", "soft/tint", "tint/paper", "tint/bg"],
      };
      for (const [role, pairs] of Object.entries(optional)) {
        const report = pairs
          .map((pair) => measure(palette, pair).label)
          .join(" ");
        t.diagnostic(`${mode} ${role} (informational) | ${report}`);
      }
    },
  );
}
