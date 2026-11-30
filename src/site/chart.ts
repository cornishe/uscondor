/**
 * Long-run chart as inline SVG, rendered once at build time. Log scale, because
 * a constant rate of inflation should look like a straight line across a century.
 * Two layouts (wide and narrow) share one data block and one hover script; CSS
 * shows the one that fits, so labels stay readable on phones.
 */

export interface ChartPoint {
  month: string; // "YYYY-MM", plotted at the end of the month
  value: number; // unrounded month-end value
  label: string; // published value, 4 decimals
}

interface Layout {
  cls: string;
  W: number;
  H: number;
  M: { top: number; right: number; bottom: number; left: number };
  xStep: number;
  font: number;
}

const LAYOUTS: Layout[] = [
  { cls: "wide", W: 1000, H: 380, M: { top: 24, right: 92, bottom: 36, left: 52 }, xStep: 10, font: 13 },
  { cls: "narrow", W: 420, H: 340, M: { top: 20, right: 64, bottom: 30, left: 40 }, xStep: 25, font: 12 },
];

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const t = (m: string) => Number(m.slice(0, 4)) + Number(m.slice(5, 7)) / 12;

function svg(points: ChartPoint[], today: { month: string; value: number; label: string }, L: Layout): string {
  const { W, H, M } = L;
  const x0 = t(points[0]!.month) - 1 / 12;
  const x1 = t(points[points.length - 1]!.month);
  const lo = Math.min(...points.map((p) => p.value), today.value);
  const hi = Math.max(...points.map((p) => p.value), today.value);
  const yLo = Math.log10(Math.min(lo, 1) * 0.9);
  const yHi = Math.log10(hi * 1.15);
  const px = (v: number) => M.left + ((v - x0) / (x1 - x0)) * (W - M.left - M.right);
  const py = (v: number) => H - M.bottom - ((Math.log10(v) - yLo) / (yHi - yLo)) * (H - M.top - M.bottom);

  const yTicks = [1, 2, 5, 10, 20, 50, 100].filter((v) => Math.log10(v) >= yLo && Math.log10(v) <= yHi);
  const xTicks: number[] = [];
  for (let y = Math.ceil(x0 / L.xStep) * L.xStep; y <= x1; y += L.xStep) xTicks.push(y);
  const path = points.map((p, i) => `${i ? "L" : "M"}${px(t(p.month)).toFixed(1)},${py(p.value).toFixed(1)}`).join("");
  const tx = px(t(today.month) - 0.5 / 12);
  const ty = py(today.value);
  const short = today.label.slice(0, today.label.indexOf(".") + 3);
  const geom = { x0, x1, yLo, yHi, W, H, ...M };

  return `<svg class="${L.cls}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="chart-title chart-desc" data-geom='${JSON.stringify(geom)}' style="--tick:${L.font}px">
${yTicks
  .map(
    (v) =>
      `<line class="grid" x1="${M.left}" x2="${W - M.right}" y1="${py(v).toFixed(1)}" y2="${py(v).toFixed(1)}"/>` +
      `<text class="tick" x="${M.left - 8}" y="${py(v).toFixed(1)}" text-anchor="end" dominant-baseline="middle">$${v}</text>`,
  )
  .join("")}
${xTicks.map((y) => `<text class="tick" x="${px(y).toFixed(1)}" y="${H - M.bottom + 20}" text-anchor="middle">${y}</text>`).join("")}
<line class="axis" x1="${M.left}" x2="${W - M.right}" y1="${H - M.bottom}" y2="${H - M.bottom}"/>
<path class="line" d="${path}"/>
<circle class="now" cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="5"/>
<text class="now-label" x="${(tx + 10).toFixed(1)}" y="${ty.toFixed(1)}" dominant-baseline="middle">$${esc(short)}</text>
<g class="hover" aria-hidden="true"><line class="cross" y1="${M.top}" y2="${H - M.bottom}"/><circle class="dot" r="5"/></g>
<rect class="hit" x="${M.left}" y="${M.top}" width="${W - M.left - M.right}" height="${H - M.top - M.bottom}"/>
</svg>`;
}

export function renderChart(points: ChartPoint[], today: { month: string; value: number; label: string }): string {
  if (points.length < 2) return "";
  const data = JSON.stringify(points.map((p) => [p.month, p.label]));
  return `<figure class="chart" id="chart">
<span class="sr-only" id="chart-title">Condor value in dollars, ${points[0]!.month.slice(0, 4)} to ${today.month.slice(0, 4)}</span>
<span class="sr-only" id="chart-desc">Month-end values on a logarithmic scale, from $1.00 in January 1913 to ${esc("$" + today.label)} today. The yearly table below has the same data.</span>
${LAYOUTS.map((L) => svg(points, today, L)).join("\n")}
<div class="tip" aria-hidden="true" hidden></div>
<figcaption>Logarithmic scale: equal vertical steps are equal percentage changes.</figcaption>
<script type="application/json" id="chart-data">${data}</script>
<script>
(() => {
  const fig = document.getElementById("chart"), tip = fig.querySelector(".tip");
  const pts = JSON.parse(document.getElementById("chart-data").textContent);
  const names = ["January","February","March","April","May","June","July","August","September","October","November","December"];
  const tm = m => Number(m.slice(0,4)) + Number(m.slice(5,7)) / 12, first = tm(pts[0][0]);
  fig.querySelectorAll("svg").forEach(svg => {
    const g = JSON.parse(svg.dataset.geom), hover = svg.querySelector(".hover");
    const cross = hover.querySelector(".cross"), dot = hover.querySelector(".dot");
    const px = v => g.left + (v - g.x0) / (g.x1 - g.x0) * (g.W - g.left - g.right);
    const py = v => g.H - g.bottom - (Math.log10(v) - g.yLo) / (g.yHi - g.yLo) * (g.H - g.top - g.bottom);
    const move = e => {
      const r = svg.getBoundingClientRect(), f = fig.getBoundingClientRect();
      const sx = (e.clientX - r.left) / r.width * g.W;
      const yr = g.x0 + (sx - g.left) / (g.W - g.left - g.right) * (g.x1 - g.x0);
      const i = Math.max(0, Math.min(pts.length - 1, Math.round((yr - first) * 12)));
      const [m, v] = pts[i], X = px(tm(m)), Y = py(Number(v));
      cross.setAttribute("x1", X); cross.setAttribute("x2", X); dot.setAttribute("cx", X); dot.setAttribute("cy", Y);
      hover.style.display = "inline"; tip.hidden = false;
      tip.textContent = "End of " + names[Number(m.slice(5,7)) - 1] + " " + m.slice(0,4) + ": $" + v;
      const left = r.left - f.left + X / g.W * r.width, top = r.top - f.top + Y / g.H * r.height;
      tip.style.left = Math.min(Math.max(left, 100), f.width - 100) + "px"; tip.style.top = top + "px";
    };
    const hit = svg.querySelector(".hit");
    hit.addEventListener("pointermove", move);
    hit.addEventListener("pointerdown", move);
    hit.addEventListener("pointerleave", () => { hover.style.display = "none"; tip.hidden = true; });
  });
})();
</script>
</figure>`;
}
