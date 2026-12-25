/** Independent beat-based Donscore layout. SCROLL is annotated, spacing stays in beats. */
export function layoutDonscore(course, initialBpm, barsPerRow = 0) {
  const notes = [],
    markers = [{ beat: 0, label: `BPM ${initialBpm}` }],
    bars = [],
    breaks = [];
  const gogos = [];
  let beat = 0,
    eventIndex = 0,
    long,
    balloonIndex = 0,
    gogoStart = null,
    barVisible = true;
  const balloons = (course.headers.BALLOON ?? '')
    .split(',')
    .filter(Boolean)
    .map(Number);
  let lastMeter = '4/4';
  for (let m = 0; m < course.measures.length; m++) {
    const measure = course.measures[m],
      length = (4 * measure.signature[0]) / measure.signature[1],
      slots = measure.data.length || 1;
    let visibleAtStart = barVisible;
    const meter = measure.displayMeter ?? measure.signature.join('/');
    if (meter !== lastMeter) markers.push({ beat, label: meter });
    lastMeter = meter;
    while (
      eventIndex < course.events.length &&
      course.events[eventIndex].measureIndex === m
    ) {
      const event = course.events[eventIndex++],
        position = beat + (length * event.position) / slots;
      switch (event.command) {
        case 'BPMCHANGE':
          markers.push({ beat: position, label: `BPM ${event.value}` });
          break;
        case 'SCROLL':
          markers.push({ beat: position, label: `×${event.value}` });
          break;
        case 'DELAY':
          markers.push({ beat: position, label: `延迟 ${event.value}s` });
          break;
        case 'GOGOSTART':
          gogoStart = position;
          markers.push({ beat: position, label: 'GOGO', gogo: true });
          break;
        case 'GOGOEND':
          if (gogoStart !== null) gogos.push([gogoStart, position]);
          gogoStart = null;
          break;
        case 'BARLINEOFF':
          barVisible = false;
          if (event.position === 0) visibleAtStart = false;
          break;
        case 'BARLINEON':
          barVisible = true;
          if (event.position === 0) visibleAtStart = true;
          break;
        case 'TTBREAK':
          breaks.push(position);
          break;
      }
    }
    bars.push({ beat, number: m + 1, visible: visibleAtStart });
    for (let p = 0; p < measure.data.length; p++) {
      const symbol = measure.data[p],
        position = beat + (length * p) / slots;
      if (symbol === '0') continue;
      if (symbol === '8') {
        if (long) long.endBeat = position;
        long = undefined;
        continue;
      }
      const note = { beat: position, symbol };
      if ('567'.includes(symbol)) {
        long = note;
        if (symbol === '7') note.hits = balloons[balloonIndex++];
      }
      notes.push(note);
    }
    beat += length;
  }
  if (gogoStart !== null) gogos.push([gogoStart, beat]);
  const rowBeats = Number(course.headers.TTROWBEAT ?? 16);
  const rows = [];
  let start = 0,
    barIndex = 0,
    breakIndex = 0;
  while (start < beat) {
    while (breakIndex < breaks.length && breaks[breakIndex] <= start + 1e-8)
      breakIndex++;
    let limit = start + rowBeats;
    if (barsPerRow && !course.headers.TTROWBEAT) {
      while (bars[barIndex]?.beat < start - 1e-8) barIndex++;
      limit = bars[barIndex + barsPerRow]?.beat ?? beat;
    }
    const end = Math.min(beat, limit, breaks[breakIndex] ?? Infinity);
    rows.push({
      start,
      end,
      manualBreak: start > 0 && Math.abs(start - breaks[breakIndex - 1]) < 1e-7,
      notes: [],
      markers: [],
      bars: [],
      gogo: [],
    });
    start = end;
  }
  if (barsPerRow || course.headers.TTROWBEAT || breaks.length) {
    const width = course.headers.TTROWBEAT
      ? rowBeats
      : rows.reduce((max, row) => Math.max(max, row.end - row.start), 0);
    for (const row of rows) row.displayBeats = width;
  }
  // Binary search avoids quadratic filtering on the maximum accepted chart.
  function at(position) {
    let left = 0,
      right = rows.length - 1;
    while (left < right) {
      const mid = (left + right) >> 1;
      if (rows[mid].end <= position) left = mid + 1;
      else right = mid;
    }
    return left;
  }
  for (const note of notes) {
    const end = note.endBeat ?? note.beat;
    for (let r = at(note.beat); r < rows.length && rows[r].start <= end; r++)
      rows[r].notes.push(note);
  }
  for (const marker of markers)
    if (rows.length) rows[at(marker.beat)].markers.push(marker);
  for (const bar of bars) if (rows.length) rows[at(bar.beat)].bars.push(bar);
  for (const gogo of gogos)
    for (let r = at(gogo[0]); r < rows.length && rows[r].start < gogo[1]; r++)
      rows[r].gogo.push(gogo);
  return rows;
}
export const DRAW_WIDTH = 960,
  DRAW_ROW_HEIGHT = 104,
  ROWS_PER_SEGMENT = 8;
export function drawDonscore(
  canvas,
  rows,
  palette,
  compact = false,
  currentBar,
) {
  canvas.width = DRAW_WIDTH;
  canvas.height = rows.length * DRAW_ROW_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = palette.paper;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const x = (row, beat) =>
    48 + ((beat - row.start) / (row.displayBeats ?? row.end - row.start)) * 864;
  rows.forEach((row, i) => {
    const y = i * DRAW_ROW_HEIGHT + 58;
    const active =
      currentBar &&
      currentBar.end > row.start + 1e-7 &&
      currentBar.beat < row.end - 1e-7;
    if (active) {
      const from = x(row, Math.max(row.start, currentBar.beat));
      const width = x(row, Math.min(row.end, currentBar.end)) - from;
      ctx.fillStyle = palette.active;
      ctx.fillRect(from, y - 27, width, 54);
      ctx.fillStyle = palette.progress;
      ctx.fillRect(from, y + 24, width, 3);
    }
    for (const span of row.gogo) {
      ctx.fillStyle = palette.gogo;
      ctx.fillRect(
        x(row, Math.max(row.start, span[0])),
        y - 18,
        x(row, Math.min(row.end, span[1])) -
          x(row, Math.max(row.start, span[0])),
        36,
      );
      if (active) {
        const from = Math.max(row.start, span[0], currentBar.beat);
        const to = Math.min(row.end, span[1], currentBar.end);
        if (to > from) {
          ctx.fillStyle = palette.active;
          ctx.fillRect(x(row, from), y - 18, x(row, to) - x(row, from), 29);
          ctx.fillStyle = palette.gogoEdge;
          ctx.fillRect(x(row, from), y + 11, x(row, to) - x(row, from), 7);
        }
      }
    }
    ctx.strokeStyle = palette.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(48, y - 18);
    ctx.lineTo(x(row, row.end), y - 18);
    ctx.moveTo(48, y + 18);
    ctx.lineTo(x(row, row.end), y + 18);
    ctx.stroke();
    ctx.font = compact ? '18px sans-serif' : '12px sans-serif';
    ctx.fillStyle = palette.muted;
    if (compact && row.manualBreak) ctx.fillText('↵', 12, y + 6);
    for (const bar of row.bars) {
      const bx = x(row, bar.beat);
      if (bar.visible) {
        ctx.beginPath();
        ctx.moveTo(bx, y - 18);
        ctx.lineTo(bx, y + 18);
        ctx.stroke();
      }
      ctx.fillText(String(bar.number), bx + 3, y + (compact ? 39 : 36));
    }
    // Divide beats without representing SCROLL as a timing change.
    ctx.setLineDash([2, 5]);
    for (let b = Math.ceil(row.start); b < row.end; b++) {
      ctx.beginPath();
      ctx.moveTo(x(row, b), y - 18);
      ctx.lineTo(x(row, b), y + 18);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    let labelEnd = 0;
    row.markers.forEach((marker, j) => {
      ctx.fillStyle = palette.ink;
      if (compact) {
        ctx.font = '18px sans-serif';
        const left = x(row, marker.beat);
        if (left < labelEnd) return;
        ctx.fillText(marker.label, left, i * DRAW_ROW_HEIGHT + 25);
        labelEnd = left + ctx.measureText(marker.label).width + 8;
        return;
      }
      ctx.font = '12px sans-serif';
      ctx.fillText(
        marker.label,
        Math.min(840, x(row, marker.beat)),
        i * DRAW_ROW_HEIGHT + 14 + (j % 2) * 14,
      );
    });
    for (const note of row.notes) {
      const nx = x(row, note.beat);
      if (note.endBeat !== undefined) {
        const left = x(row, Math.max(row.start, note.beat)),
          right = x(row, Math.min(row.end, note.endBeat));
        const radius = note.symbol === '6' ? 13 : 9;
        ctx.strokeStyle = note.symbol === '7' ? palette.balloon : palette.roll;
        ctx.lineWidth = radius * 2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(right, y);
        ctx.stroke();
        ctx.lineCap = 'butt';
        if (note.symbol === '7' && note.beat >= row.start) {
          ctx.font = 'bold 13px sans-serif';
          const label = `${note.hits}打`;
          const labelX = left + Math.max(12, Math.min(24, (right - left) / 2));
          const labelWidth = ctx.measureText(label).width;
          ctx.fillStyle = palette.balloon;
          ctx.fillRect(labelX - labelWidth / 2 - 3, y - 9, labelWidth + 6, 18);
          ctx.fillStyle = palette.ink;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, labelX, y);
          ctx.textAlign = 'start';
          ctx.textBaseline = 'alphabetic';
        }
        continue;
      }
      ctx.fillStyle =
        note.symbol === '1' || note.symbol === '3' ? palette.don : palette.kat;
      ctx.beginPath();
      ctx.arc(nx, y, '34'.includes(note.symbol) ? 13 : 9, 0, 2 * Math.PI);
      ctx.fill();
      ctx.strokeStyle = palette.ink;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  });
}
