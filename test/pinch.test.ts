import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as echarts from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { createTimeChart } from "../src/chart";
import type { TimeChart, TimeChartOptions } from "../src/types";

// Real ECharts models and actions in Node, with SVG SSR; `canvas` stands for
// the element ECharts listens on, inside the host.
const instances = vi.hoisted(() => [] as echarts.EChartsType[]);
vi.mock("echarts/core", async importOriginal => {
  const actual = await importOriginal<typeof echarts>();
  return { ...actual, init: () => {
    const chart = actual.init(null, undefined, { renderer: "svg", ssr: true, width: 1000, height: 400 });
    instances.push(chart);
    return chart;
  } };
});
echarts.use([SVGRenderer]);

const DAY = 86_400_000;
// The plot spans x 64..864: with the 10-day window below, 80px per day.
const LEFT = 64, PX_PER_DAY = 80, MIDDLE = 200;
const charts: TimeChart[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  charts.forEach(c => c.destroy()); charts.length = 0; instances.length = 0;
  document.body.replaceChildren(); vi.useRealTimers(); vi.restoreAllMocks();
});
function create(extra: Partial<TimeChartOptions> = {}) {
  const onWindowChange = vi.fn();
  const el = document.body.appendChild(document.createElement("div"));
  const chart = createTimeChart(el, {
    series: [{ id: "a", label: "A", points: [[0, 1], [30 * DAY, 2]] }],
    window: { start: 10 * DAY, end: 20 * DAY }, legend: { width: 112 }, theme: "light", onWindowChange, ...extra,
  });
  charts.push(chart);
  const canvas = el.appendChild(document.createElement("canvas"));
  return { chart, canvas, onWindowChange };
}
type Finger = [x: number, y: number];
/** Dispatches a touch event with the fingers still on screen; returns it. */
function touch(target: Element, type: string, ...fingers: Finger[]): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { touches: fingers.map(([clientX, clientY]) => ({ clientX, clientY, target })) });
  target.dispatchEvent(event);
  return event;
}
/** Two fingers around `day` (in the initial window), `gap` px apart. */
function around(day: number, gap: number): [Finger, Finger] {
  const x = LEFT + (day - 10) * PX_PER_DAY;
  return [[x - gap / 2, MIDDLE], [x + gap / 2, MIDDLE]];
}
function putDown(target: Element, fingers: [Finger, Finger]) {
  touch(target, "touchstart", fingers[0]); touch(target, "touchstart", ...fingers);
}
function expectWindow(chart: TimeChart, start: number, end: number) {
  expect(chart.getWindow().start / DAY).toBeCloseTo(start, 6);
  expect(chart.getWindow().end / DAY).toBeCloseTo(end, 6);
}

it("does not move the window when a second finger is put down", () => {
  const { chart, canvas } = create();
  putDown(canvas, around(15, 100));
  expectWindow(chart, 10, 20);
});
it.each([
  ["spreading twice as far halves the window", 100, 200, 12.5, 17.5],
  ["closing to half the distance doubles it", 200, 100, 5, 25],
])("follows the fingers: %s", (_, from, to, start, end) => {
  const { chart, canvas } = create();
  putDown(canvas, around(15, from)); touch(canvas, "touchmove", ...around(15, to));
  expectWindow(chart, start, end);
});
it("depends on where the fingers end, not on how many events report it", () => {
  const { chart, canvas } = create();
  putDown(canvas, around(15, 100));
  // Firefox reports each position once per finger.
  for (let gap = 110; gap <= 200; gap += 10) for (let i = 0; i < 2; i++) touch(canvas, "touchmove", ...around(15, gap));
  expectWindow(chart, 12.5, 17.5);
});
it("draws nothing for a position already shown", () => {
  const { canvas } = create();
  const draw = vi.spyOn(instances.at(-1)!, "dispatchAction");
  putDown(canvas, around(15, 100)); touch(canvas, "touchmove", ...around(15, 100));
  expect(draw).not.toHaveBeenCalled();
  for (let i = 0; i < 2; i++) touch(canvas, "touchmove", ...around(15, 200));
  expect(draw).toHaveBeenCalledOnce();
});
it("keeps the time between the fingers under them", () => {
  const { chart, canvas } = create();
  putDown(canvas, around(12, 100)); touch(canvas, "touchmove", ...around(12, 200));
  expectWindow(chart, 11, 16);
});
it("zooms the same for fingers spread vertically", () => {
  const { chart, canvas } = create();
  const x = LEFT + 5 * PX_PER_DAY;
  putDown(canvas, [[x, 150], [x, 250]]); touch(canvas, "touchmove", [x, 100], [x, 300]);
  expectWindow(chart, 12.5, 17.5);
});
it("pans when both fingers move together", () => {
  const { chart, canvas } = create();
  putDown(canvas, around(15, 100)); touch(canvas, "touchmove", ...around(17, 100));
  expectWindow(chart, 8, 18);
});
it("stops at the ends of the axis, like the wheel and drag", () => {
  const { chart, canvas } = create();
  // Data padded by twice its 30-day span on both sides.
  putDown(canvas, around(15, 400)); touch(canvas, "touchmove", ...around(15, 4));
  expectWindow(chart, -60, 90);
});
it("starts again from the fingers left when one is lifted and put back", () => {
  const { chart, canvas } = create();
  putDown(canvas, around(15, 100)); touch(canvas, "touchmove", ...around(15, 200));
  touch(canvas, "touchend", around(15, 200)[0]);
  touch(canvas, "touchmove", around(18, 200)[0]);
  expectWindow(chart, 12.5, 17.5);
  touch(canvas, "touchstart", ...around(15, 50));
  expectWindow(chart, 12.5, 17.5);
  touch(canvas, "touchmove", ...around(15, 100));
  expectWindow(chart, 13.75, 16.25);
});
it("reports the window once and moves linked charts with it", () => {
  const a = create({ link: "pinch" }), b = create({ link: "pinch" });
  putDown(a.canvas, around(15, 100)); touch(a.canvas, "touchmove", ...around(15, 200)); touch(a.canvas, "touchend");
  vi.advanceTimersByTime(1000);
  expectWindow(b.chart, 12.5, 17.5);
  for (const { onWindowChange } of [a, b]) expect(onWindowChange).toHaveBeenCalledOnce();
});
it("keeps two-finger events from the browser and ECharts, and leaves one finger to them", () => {
  const { canvas } = create();
  const seen: string[] = [];
  for (const type of ["touchstart", "touchmove", "touchend"]) canvas.addEventListener(type, e => seen.push(`${type} ${(e as TouchEvent).touches.length}`));
  const [one, two] = around(15, 100);
  expect(touch(canvas, "touchstart", one).defaultPrevented).toBe(false);
  expect(touch(canvas, "touchmove", one).defaultPrevented).toBe(false);
  expect(touch(canvas, "touchstart", one, two).defaultPrevented).toBe(true);
  expect(touch(canvas, "touchmove", one, two).defaultPrevented).toBe(true);
  touch(canvas, "touchend", one); touch(canvas, "touchmove", one);
  // The last lift ends the press ECharts saw start.
  touch(canvas, "touchend");
  expect(seen).toEqual(["touchstart 1", "touchmove 1", "touchend 0"]);
  touch(canvas, "touchstart", one); touch(canvas, "touchmove", one);
  expect(seen.slice(3)).toEqual(["touchstart 1", "touchmove 1"]);
});
it("leaves a pinch outside the plot to the page", () => {
  const { chart, canvas } = create();
  const legend: [Finger, Finger] = [[900, 150], [980, 150]];
  touch(canvas, "touchstart", legend[0]);
  expect(touch(canvas, "touchstart", ...legend).defaultPrevented).toBe(false);
  expect(touch(canvas, "touchmove", [600, 150], [980, 150]).defaultPrevented).toBe(false);
  expectWindow(chart, 10, 20);
});
it("ignores touches once destroyed", () => {
  const { chart, canvas } = create();
  putDown(canvas, around(15, 100)); chart.destroy();
  expect(touch(canvas, "touchmove", ...around(15, 200)).defaultPrevented).toBe(false);
});
