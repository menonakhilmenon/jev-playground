// Tiny hand-rolled SVG line chart (single series, 0..1 domain) with hover crosshair + tooltip.
const NS = 'http://www.w3.org/2000/svg';

export interface LineChartOpts { title: string; color: string; format?: (v: number) => string; yMin?: number; yMax?: number }

export class LineChart {
  private root: HTMLElement;
  private svg: SVGSVGElement;
  private valueEl: HTMLElement;
  private tip: HTMLDivElement;
  private data: number[] = [];
  private opts: Required<LineChartOpts>;
  private W = 360; private H = 140;
  private m = { l: 34, r: 10, t: 8, b: 18 };

  constructor(host: HTMLElement, opts: LineChartOpts) {
    this.opts = { format: (v) => v.toFixed(2), yMin: 0, yMax: 1, ...opts };
    this.root = document.createElement('div');
    this.root.className = 'chart';
    this.root.style.setProperty('--series', opts.color);
    const head = document.createElement('div');
    head.className = 'chart-head';
    head.innerHTML = `<span class="chart-title"><i class="swatch"></i>${opts.title}</span><span class="chart-value">–</span>`;
    this.valueEl = head.querySelector('.chart-value')!;
    this.svg = document.createElementNS(NS, 'svg');
    this.svg.setAttribute('viewBox', `0 0 ${this.W} ${this.H}`);
    this.svg.setAttribute('role', 'img');
    this.svg.setAttribute('aria-label', opts.title);
    this.tip = document.createElement('div');
    this.tip.className = 'chart-tip';
    const wrap = document.createElement('div');
    wrap.className = 'chart-plot';
    wrap.append(this.svg, this.tip);
    this.root.append(head, wrap);
    host.appendChild(this.root);
    wrap.addEventListener('pointermove', (e) => this.hover(e, wrap));
    wrap.addEventListener('pointerleave', () => { this.tip.style.opacity = '0'; this.svg.querySelector('.xhair')?.setAttribute('opacity', '0'); });
    new ResizeObserver(() => {
      const w = Math.round(wrap.clientWidth), h = Math.round(wrap.clientHeight);
      if (w > 0 && h > 0 && (w !== this.W || h !== this.H)) { this.W = w; this.H = h; this.svg.setAttribute('viewBox', `0 0 ${w} ${h}`); this.draw(); }
    }).observe(wrap);
    this.draw();
  }

  set(data: number[]): void { this.data = data; this.draw(); }

  private x(i: number): number { const n = Math.max(1, this.data.length - 1); return this.m.l + (i / n) * (this.W - this.m.l - this.m.r); }
  private y(v: number): number { const { yMin, yMax } = this.opts; return this.m.t + (1 - (v - yMin) / (yMax - yMin)) * (this.H - this.m.t - this.m.b); }

  private draw(): void {
    const { yMin, yMax, format } = this.opts;
    const parts: string[] = [];
    for (const g of [yMin, (yMin + yMax) / 2, yMax]) {
      const yy = this.y(g).toFixed(1);
      parts.push(`<line class="gridline" x1="${this.m.l}" x2="${this.W - this.m.r}" y1="${yy}" y2="${yy}"/>`);
      parts.push(`<text class="axis" x="${this.m.l - 6}" y="${yy}" text-anchor="end" dominant-baseline="middle">${g.toFixed(1)}</text>`);
    }
    if (this.data.length > 1) {
      const d = this.data.map((v, i) => `${i ? 'L' : 'M'}${this.x(i).toFixed(1)},${this.y(v).toFixed(1)}`).join('');
      parts.push(`<path class="line" d="${d}"/>`);
      const li = this.data.length - 1;
      parts.push(`<circle class="end" cx="${this.x(li).toFixed(1)}" cy="${this.y(this.data[li]!).toFixed(1)}" r="3.5"/>`);
    } else {
      parts.push(`<text class="axis" x="${this.W / 2}" y="${this.H / 2}" text-anchor="middle">waiting for data…</text>`);
    }
    parts.push(`<text class="axis" x="${this.m.l}" y="${this.H - 3}">${this.data.length ? 'events →' : ''}</text>`);
    parts.push(`<line class="xhair" y1="${this.m.t}" y2="${this.H - this.m.b}" opacity="0"/>`);
    this.svg.innerHTML = parts.join('');
    const last = this.data[this.data.length - 1];
    this.valueEl.textContent = last === undefined ? '–' : format(last);
  }

  private hover(e: PointerEvent, wrap: HTMLElement): void {
    if (this.data.length < 2) return;
    const r = wrap.getBoundingClientRect();
    const vx = ((e.clientX - r.left) / r.width) * this.W;
    const n = this.data.length - 1;
    const i = Math.max(0, Math.min(n, Math.round(((vx - this.m.l) / (this.W - this.m.l - this.m.r)) * n)));
    const xh = this.svg.querySelector('.xhair')!;
    xh.setAttribute('x1', String(this.x(i))); xh.setAttribute('x2', String(this.x(i))); xh.setAttribute('opacity', '1');
    this.tip.textContent = `event ${i + 1}: ${this.opts.format(this.data[i]!)}`;
    this.tip.style.left = `${(this.x(i) / this.W) * r.width}px`;
    this.tip.style.opacity = '1';
  }
}
