export const COMPILER_VERSION = 'web-tja/2';
/** Compile validated TJA. Capture per-object velocity; round only absolute times. */
export function compileChart(course, headers, sampleRate) {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0)
    throw new Error('Invalid sample rate');
  let bpm = Number(headers.BPM),
    time = 0 - Number(headers.OFFSET ?? 0),
    scroll = 1;
  if (!Number.isFinite(bpm) || bpm <= 0 || !Number.isFinite(time))
    throw new Error('Invalid chart timing');
  let gogo = false,
    barVisible = true,
    eventIndex = 0,
    balloonIndex = 0;
  const notes = [],
    bars = [],
    segments = [];
  const balloons = (course.headers.BALLOON ?? '')
    .split(',')
    .filter(Boolean)
    .map(Number);
  let long;
  const sample = () => Math.round(time * sampleRate) || 0;
  const velocity = () => ({
    bpm,
    scroll,
    unitsPerSecond: (bpm / 60) * scroll,
  });
  const advance = (seconds) => {
    if (!seconds) return;
    const previous = segments.at(-1);
    if (
      previous &&
      previous.endTimeSeconds === time &&
      previous.bpm === bpm &&
      previous.scroll === scroll &&
      previous.gogo === gogo
    ) {
      previous.endTimeSeconds = time + seconds;
      previous.endSample = Math.round((time + seconds) * sampleRate);
    } else
      segments.push({
        startSample: sample(),
        endSample: Math.round((time + seconds) * sampleRate),
        startTimeSeconds: time,
        endTimeSeconds: time + seconds,
        ...velocity(),
        gogo,
      });
    time += seconds;
  };
  const events = (measure, slot) => {
    while (eventIndex < course.events.length) {
      const event = course.events[eventIndex];
      if (event.measureIndex !== measure || event.position !== slot) break;
      eventIndex++;
      switch (event.command) {
        case 'BPMCHANGE':
          bpm = event.value;
          break;
        case 'SCROLL':
          scroll = event.value;
          break;
        case 'DELAY':
          advance(event.value);
          break;
        case 'GOGOSTART':
          gogo = true;
          break;
        case 'GOGOEND':
          gogo = false;
          break;
        case 'BARLINEON':
          barVisible = true;
          break;
        case 'BARLINEOFF':
          barVisible = false;
          break;
        case 'MEASURE':
        case 'TTBREAK':
          break;
        default:
          throw new Error(`Unsupported chart command: ${event.command}`);
      }
    }
  };
  for (let m = 0; m < course.measures.length; m++) {
    const measure = course.measures[m],
      slots = measure.data.length || 1;
    const beatsPerSlot =
      (4 * measure.signature[0]) / measure.signature[1] / slots;
    for (let p = 0; p < slots; p++) {
      events(m, p);
      if (p === 0)
        bars.push({
          sample: sample(),
          ...velocity(),
          visible: barVisible,
          number: m + 1,
        });
      const symbol = measure.data[p] ?? '0';
      if (symbol === '8') {
        if (!long) throw new Error('Unmatched long-note end');
        long.endSample = sample();
        long = undefined;
      } else if (symbol !== '0') {
        if (!'1234567'.includes(symbol) || long)
          throw new Error('Unsupported or overlapping chart note');
        const note = {
          id: notes.length,
          kind:
            symbol === '1' || symbol === '3'
              ? 'don'
              : symbol === '2' || symbol === '4'
                ? 'kat'
                : symbol === '7'
                  ? 'balloon'
                  : 'roll',
          big: '346'.includes(symbol),
          dueSample: sample(),
          timeSeconds: time,
          ...velocity(),
          gogo,
        };
        if (symbol === '7') {
          note.hits = balloons[balloonIndex++];
          if (!Number.isInteger(note.hits) || note.hits <= 0)
            throw new Error('Missing balloon count');
        }
        notes.push(note);
        if ('567'.includes(symbol)) long = note;
      }
      advance((beatsPerSlot * 60) / bpm);
    }
    events(m, measure.data.length);
  }
  events(course.measures.length, 0);
  if (long || eventIndex !== course.events.length)
    throw new Error('Incomplete chart timeline');
  return {
    version: COMPILER_VERSION,
    sampleRate,
    notes,
    bars,
    segments,
    durationSamples: sample(),
    earliestSample:
      notes[0]?.dueSample ?? Math.round(-Number(headers.OFFSET) * sampleRate),
    totalCombo: notes.filter((n) => n.kind === 'don' || n.kind === 'kat')
      .length,
  };
}
