import {
  drawDonscore,
  DRAW_ROW_HEIGHT,
  DRAW_WIDTH,
  layoutDonscore,
} from './tja/donscore.js';
import { floorIndex } from './tja/edit.js';
import { palette } from './chart-style.js';
import { byId, element } from './ui.js';

export function noteColor(symbol) {
  return '13'.includes(symbol)
    ? palette.don
    : '24'.includes(symbol)
      ? palette.kat
      : symbol === '7'
        ? palette.balloon
        : palette.roll;
}

function surface(
  canvas,
  width = canvas.clientWidth,
  height = canvas.clientHeight,
) {
  const scale = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(width * scale))
    canvas.width = Math.round(width * scale);
  if (canvas.height !== Math.round(height * scale))
    canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return ctx;
}

export function scoreView(signal) {
  const area = byId('edit-score'),
    pages = byId('edit-pages'),
    head = byId('edit-head');
  const canvas = element('canvas'),
    buffer = element('canvas');
  pages.replaceChildren(canvas);
  let rows = [],
    active,
    followedRow,
    rowHeight,
    width,
    model;
  function render() {
    if (area.hidden || !model || !area.clientWidth) return;
    const top = area.scrollTop;
    const from = Math.floor(top / rowHeight),
      to = Math.ceil((top + area.clientHeight) / rowHeight);
    const visible = rows.slice(from, to);
    if (!visible.length) return;
    drawDonscore(buffer, visible, palette, true, active);
    const height = Math.min(area.clientHeight, rowHeight * rows.length);
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';
    const ctx = surface(canvas, width, height);
    ctx.drawImage(
      buffer,
      0,
      from * rowHeight - top,
      width,
      visible.length * rowHeight,
    );
  }
  area.addEventListener('scroll', render, { signal });
  return {
    resize() {
      if (!model || area.hidden) return;
      followedRow = undefined;
      width = area.clientWidth;
      rowHeight = (width * DRAW_ROW_HEIGHT) / DRAW_WIDTH;
      pages.style.height = rows.length * rowHeight + 'px';
      if (area.clientWidth !== width) {
        width = area.clientWidth;
        rowHeight = (width * DRAW_ROW_HEIGHT) / DRAW_WIDTH;
        pages.style.height = rows.length * rowHeight + 'px';
      }
      render();
    },
    update(draft) {
      model = draft;
      active = undefined;
      rows = layoutDonscore(
        model.course,
        Number(model.document.headers.BPM),
        4,
      );
      for (const row of rows) {
        const marks = new Map();
        for (const marker of row.markers) {
          const key = marker.beat;
          const label = marker.label.replace(/^BPM (\d+\.\d{2})\d+$/, 'BPM $1');
          if (!marks.has(key)) marks.set(key, new Set());
          marks.get(key).add(label);
        }
        row.markers = Array.from(marks, ([beat, labels]) => ({
          beat,
          label: [...labels].join(' · '),
        })).sort((a, b) => a.beat - b.beat);
      }
      this.resize();
    },
    locate(event) {
      const rect = area.getBoundingClientRect();
      const row =
        rows[
          Math.floor((event.clientY - rect.top + area.scrollTop) / rowHeight)
        ];
      if (!row) return null;
      const f = ((event.clientX - rect.left) / width - 0.05) / 0.9;
      return Math.min(row.end, row.start + Math.max(0, f) * row.displayBeats);
    },
    follow(beat, scroll) {
      if (area.hidden || !rowHeight) return;
      const i = floorIndex(rows, beat + 1e-7, (r) => r.start),
        row = rows[i];
      const y = i * rowHeight;
      const bar = model.barAt(beat);
      if (scroll && followedRow !== i) {
        area.scrollTop = y + (rowHeight - area.clientHeight) / 2;
        followedRow = i;
      }
      if (!scroll) followedRow = undefined;
      if (active !== bar) {
        active = bar;
        render();
      }
      head.style.left =
        width * (0.05 + (0.9 * (beat - row.start)) / row.displayBeats) + 'px';
      head.style.height = rowHeight * 0.68 + 'px';
      head.style.top = y + rowHeight * 0.21 + 'px';
    },
  };
}

// Match the textarea's unwrapped 24px lines. A measure may share its first
// or last line with a neighbour, or span several lines of commands and notes.
export function sourceView(source) {
  let previousBar, previousOffset;
  const lineHeight = 24,
    pad = 15;
  function show(model, beat, center, typing) {
    const bar = model.barAt(beat);
    const { sourceLine: first, endLine: last } = bar;
    const offset = Math.min(
      bar.comma,
      Math.max(bar.sourceStart, model.atBeat(beat)),
    );
    if (previousBar === bar && previousOffset === offset && !center) return;
    const index = floorIndex(model.lineOffsets, offset, (n) => n);
    const col = offset - model.lineOffsets[index];
    const top = first * lineHeight + pad;
    const bottom = (last + 1) * lineHeight + pad;
    const left = model.text
      .slice(model.lineOffsets[first], bar.sourceStart)
      .trim()
      ? bar.sourceStart - model.lineOffsets[first]
      : 0;
    const right = bar.comma - model.lineOffsets[last] + 1;
    const shared = /^[ \t]*[0-8,]/.test(
      model.text.slice(bar.comma + 1, model.lineOffsets[last + 1]),
    );
    const layers = [];
    function rect(color, x, y, width, height) {
      layers.push(
        'linear-gradient(' +
          color +
          ',' +
          color +
          ') calc(' +
          pad +
          'px + ' +
          x +
          'ch) ' +
          y +
          'px / ' +
          width +
          ' ' +
          height +
          'px no-repeat local',
      );
    }
    if (!typing)
      rect(palette.caret, col, index * lineHeight + pad, '1ch', lineHeight);
    const highlight = palette.active;
    if (first === last)
      rect(
        highlight,
        left,
        top,
        shared ? right - left + 'ch' : '100%',
        lineHeight,
      );
    else {
      rect(highlight, left, top, '100%', lineHeight);
      if (last > first + 1)
        rect(
          highlight,
          0,
          top + lineHeight,
          '100%',
          bottom - top - 2 * lineHeight,
        );
      rect(
        highlight,
        0,
        bottom - lineHeight,
        shared ? right + 'ch' : '100%',
        lineHeight,
      );
    }
    source.style.background = layers.join(',') + ', ' + palette.textPaper;
    if (!typing) {
      source.setSelectionRange(offset, offset);
      if (center || previousBar !== bar || bottom - top > source.clientHeight) {
        const mid =
          bottom - top > source.clientHeight
            ? pad + (index + 0.5) * lineHeight
            : (top + bottom) / 2;
        source.scrollTop = mid - source.clientHeight / 2;
      }
      const x = col * 9 + pad;
      if (
        center ||
        x < source.scrollLeft ||
        x + 24 > source.scrollLeft + source.clientWidth
      )
        source.scrollLeft = x - source.clientWidth / 2;
    }
    previousBar = bar;
    previousOffset = offset;
  }
  return show;
}

export function laneMetrics(canvas, model, beat, zoom) {
  const width = canvas.clientWidth;
  const padding = Math.min(30, width * 0.07);
  const scale =
    ((width - 2 * padding) * zoom) / 100 / model.barAt(beat).length.number();
  const focus = Math.min(
    width - padding,
    Math.max(padding, width - padding - (model.end - beat) * scale),
  );
  return { focus, scale };
}

export function laneView(canvas, model, beat, grid, metrics, hover, pending) {
  const ctx = surface(canvas),
    w = canvas.clientWidth,
    h = canvas.clientHeight;
  const { focus, scale } = metrics,
    y = h * 0.54;
  const radius = Math.max(6, Math.min(19, h * 0.096, (scale * 1.8) / grid)),
    half = Math.min(42, h * 0.21);
  const x = (b) => focus + (b - beat) * scale;
  const start = beat - focus / scale,
    end = start + w / scale;
  const line = (p, a, b, color, width = 1) => {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(p), a, width, b - a);
  };
  ctx.fillStyle = palette.track;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = palette.paper;
  ctx.fillRect(x(0), 0, model.end * scale, h);
  ctx.fillStyle = palette.grid;
  ctx.fillRect(0, y - half, w, half * 2);
  ctx.font = '12px system-ui';
  let gogo = null;
  for (const e of model.commands) {
    if (e.beat > end) break;
    if (e.command === 'GOGOSTART') gogo = e.beat;
    if (e.command === 'GOGOEND' && gogo !== null) {
      ctx.fillStyle = palette.gogo;
      ctx.fillRect(x(gogo), y - half, (e.beat - gogo) * scale, half * 2);
      gogo = null;
    }
  }
  if (gogo !== null) {
    ctx.fillStyle = palette.gogo;
    ctx.fillRect(x(gogo), y - half, (model.end - gogo) * scale, half * 2);
  }
  for (let i = model.barAt(start).index; i < model.bars.length; i++) {
    const bar = model.bars[i];
    if (bar.beat > end) break;
    const left = x(bar.beat),
      right = x(bar.end);
    line(left, 28, h - 22, palette.bar, 1.5);
    ctx.fillStyle = palette.muted;
    const meter =
      bar.meter !== (model.bars[i - 1]?.meter ?? '4/4')
        ? '  ·  ' + bar.meter
        : '';
    if (left < w - 32) ctx.fillText(i + 1 + meter, left + 5, 20);
    for (let j = 1; (j * 4) / grid < bar.length.number() - 1e-7; j++) {
      const p = left + (j * scale * 4) / grid;
      line(
        p,
        y - half,
        y + half,
        (j * 4) % grid === 0 ? palette.division : palette.subdivision,
      );
    }
    if (i === model.bars.length - 1) line(right, 25, h - 22, palette.bar, 2);
  }
  const labels = {
    BPMCHANGE: 'BPM ',
    SCROLL: 'HS ',
    GOGOSTART: 'GGT 开',
    GOGOEND: 'GGT 关',
    DELAY: '延迟 ',
  };
  const marks = new Map();
  for (const e of model.commands) {
    if (e.beat > end) break;
    if (e.beat < start - 1 || !labels[e.command]) continue;
    const p = x(e.beat);
    const label = labels[e.command] + (e.value ?? '');
    line(p, y + half, h - 24, palette.event);
    ctx.fillStyle = palette.accent;
    const shift = marks.get(p) ?? 0;
    ctx.fillText(label, p + shift + 3, h - 9);
    marks.set(p, shift + ctx.measureText(label).width + 8);
  }
  for (const note of model.notes) {
    if (note.beat > end + 1) break;
    if (note.symbol === '8' || (note.pair?.beat ?? note.beat) < start - 1)
      continue;
    const p = x(note.beat),
      r = radius * ('346'.includes(note.symbol) ? 1.38 : 1);
    const tail = x(note.pair?.beat ?? note.beat);
    ctx.beginPath();
    ctx.arc(p, y, r, Math.PI / 2, Math.PI * 1.5);
    ctx.arc(tail, y, r, -Math.PI / 2, Math.PI / 2);
    ctx.closePath();
    ctx.fillStyle = noteColor(note.symbol);
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = palette.outline;
    ctx.stroke();
    if (note.symbol === '7') {
      ctx.fillStyle = palette.balloonInk;
      ctx.fillText(
        model.course.headers.BALLOON.split(',')[note.balloon] + ' 打',
        p - 5,
        y + 4,
      );
    }
  }
  if (pending) line(x(pending.beat), 35, h - 25, palette.roll, 3);
  if (hover !== null)
    line(x(hover), y - half - 8, y + half + 8, palette.hover, 2);
  line(focus, 0, h, palette.head, 2);
  ctx.beginPath();
  ctx.moveTo(focus - 7, 0);
  ctx.lineTo(focus + 9, 0);
  ctx.lineTo(focus + 1, 10);
  ctx.fillStyle = palette.head;
  ctx.fill();
}

export function waveform(canvas) {
  let peaks = [],
    buffer;
  function sample(audio) {
    buffer = audio;
    peaks = [];
    if (!audio) return;
    const data = audio.getChannelData(0);
    const stride = Math.max(1, Math.ceil(data.length / 4000));
    for (let i = 0; i < data.length; i += stride) {
      let peak = 0;
      for (let j = i; j < i + stride && j < data.length; j++)
        peak = Math.max(peak, Math.abs(data[j]));
      peaks.push(peak);
    }
  }
  function draw(model, beat) {
    const ctx = surface(canvas),
      w = canvas.clientWidth,
      h = canvas.clientHeight;
    const from = model.timeAt(0),
      duration = model.timeAt(model.end) - from;
    const now = model.timeAt(beat),
      head = ((now - from) / duration) * w;
    ctx.fillStyle = palette.wavePaper;
    ctx.fillRect(0, 0, head, h);
    for (let p = 0; p < w; p += 2) {
      const t = from + (p / w) * duration;
      const value = buffer
        ? (peaks[Math.floor((t / buffer.duration) * peaks.length)] ?? 0)
        : 0;
      const height = Math.max(1, value * (h - 10));
      ctx.fillStyle = p < head ? palette.played : palette.wave;
      ctx.fillRect(p, (h - height) / 2, 1.6, height);
    }
    ctx.fillStyle = palette.accent;
    ctx.fillRect(head, 0, 2, h);
  }
  return { sample, draw };
}
