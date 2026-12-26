import { byId, element } from './ui.js';
import { EditorAudioController } from './editor-player.js';
import { DIFFICULTIES } from './chart-style.js';
import {
  changeMeter,
  hasBreak,
  parseDraft,
  placeNote,
  setCommand,
  setRowBeats,
  snap,
  toggleBreak,
  toggleGogo,
} from './tja/edit.js';
import {
  laneMetrics,
  laneView,
  noteColor,
  scoreView,
  sourceView,
  waveform,
} from './editor-view.js';

const get = (name) => byId('edit-' + name);
const dialog = byId('editor');
const tools = ['擦除', '咚', '咔', '大咚', '大咔', '连打', '大连打', '气球'];
const formatTime = (seconds) => {
  const t = Math.abs(seconds);
  return (
    (seconds < 0 ? '−' : '') +
    Math.floor(t / 60) +
    ':' +
    (t % 60).toFixed(2).padStart(5, '0')
  );
};
for (const n of [4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192])
  get('grid').append(
    element('option', { value: n, text: '1/' + n, selected: n === 16 }),
  );

export function openEditor(chart, save, matchAudio, createPlayback) {
  const controller = new AbortController(),
    { signal } = controller;
  const on = (node, name, fn, options = {}) =>
    node.addEventListener(name, fn, { signal, ...options });
  const source = get('source'),
    area = get('score'),
    menu = get('menu');
  const lane = get('lane'),
    scroll = get('scroll'),
    wave = get('wave'),
    body = dialog.querySelector('.edit-body');
  const score = scoreView(signal),
    overview = waveform(wave);
  const showSource = sourceView(source);
  const grid = () => Number(get('grid').value);
  const metrics = () =>
    laneMetrics(lane, model, beat, Number(get('zoom').value));
  // Keep the scrollbar continuous across changes of meter.
  const scrollScale = () =>
    (((lane.clientWidth * Number(get('zoom').value)) / 100) *
      model.bars.length) /
    model.end;
  get('rate').value = '1';
  get('zoom').value = '100';
  let model,
    beat = 0,
    playing = false,
    frame;
  let hover = null,
    pending = null,
    tool = '1',
    drag = null;
  let valid = true,
    saving = false,
    textMode = false,
    expectedScroll = 0;
  const soundsToggle = get('sounds');
  soundsToggle.checked = true;
  soundsToggle.disabled = false;
  soundsToggle.title = '';
  const onWaveform = (buffer) => {
    overview.sample(buffer);
    overview.draw(model, beat);
  };
  const callbacks = {
    onAudioLabel: (text) => {
      get('audio').textContent = text;
    },
    onWaveform,
    onSoundsState: (available, reason = '') => {
      if (!available) soundsToggle.checked = false;
      soundsToggle.disabled = !available;
      soundsToggle.title = reason;
    },
  };
  const player = createPlayback
    ? createPlayback(callbacks)
    : new EditorAudioController(callbacks);
  let previousText = chart.text;
  const undo = [],
    redo = [];
  const status = (text, error = false) => {
    get('status').textContent = text;
    get('status').classList.toggle('error', error);
  };
  const hint = () =>
    status(
      '点击谱面图定位，右键设置指令。轨道点击放置，拖动或滚轮移动，空格播放，方向键逐格移动。',
    );
  const current = () => Math.min(model.end, snap(model, beat, grid()));
  function readout() {
    const bar = model.barAt(beat);
    get('position').textContent =
      '第 ' + (bar.index + 1) + ' / ' + model.bars.length + ' 小节';
    get('beat').textContent =
      bar.meter +
      ' 拍  ·  第 ' +
      Number((beat - bar.beat + 1).toFixed(3)) +
      ' 拍';
    get('clock').textContent =
      formatTime(model.timeAt(beat)) +
      ' / ' +
      formatTime(model.timeAt(model.end));
  }
  function drawLane() {
    laneView(lane, model, beat, grid(), metrics(), hover, pending);
  }
  function draw(follow = true) {
    readout();
    score.follow(beat, follow);
    if (textMode && valid)
      showSource(
        model,
        beat,
        false,
        !playing && document.activeElement === source,
      );
    drawLane();
    overview.draw(model, beat);
    const target = Math.round(beat * scrollScale());
    if (Math.abs(scroll.scrollLeft - target) > 0.5) scroll.scrollLeft = target;
    expectedScroll = scroll.scrollLeft;
  }
  function resize() {
    scroll.firstElementChild.style.width =
      scroll.clientWidth + Math.ceil(model.end * scrollScale()) + 'px';
    score.resize();
    draw();
  }
  function pause() {
    get('controls').inert = false;
    get('layout').inert = false;
    playing = false;
    cancelAnimationFrame(frame);
    player.pause();
    get('play').textContent = '▶ 播放';
  }
  function tick() {
    if (!playing) return;
    player.tick();
    const seconds = player.seconds();
    beat = model.beatAt(seconds);
    draw();
    if (seconds >= model.timeAt(model.end)) {
      pause();
      controls();
    } else frame = requestAnimationFrame(tick);
  }
  function play() {
    if (!valid) return;
    hover = null;
    get('controls').inert = true;
    get('layout').inert = true;
    if (beat >= model.end - 1e-7) beat = 0;
    playing = true;
    get('play').textContent = 'Ⅱ 暂停';
    const start = model.timeAt(beat);
    player.play(model, start, Number(get('rate').value), soundsToggle.checked);
    tick();
  }
  function seek(value, follow = true) {
    pause();
    beat = Math.max(0, Math.min(model.end, value));
    draw(follow);
    controls();
  }
  function switchView(showText) {
    textMode = showText;
    area.hidden = showText;
    source.hidden = !showText;
    get('layout').hidden = showText;
    get('show-score').setAttribute('aria-pressed', String(!showText));
    get('show-text').setAttribute('aria-pressed', String(showText));
    if (showText && !playing) source.focus({ preventScroll: true });
    resize();
    if (showText && valid) showSource(model, beat, true, false);
  }
  function historyButtons() {
    get('undo').disabled = saving || !undo.length;
    get('redo').disabled = saving || !redo.length;
  }
  function setSaving(active) {
    saving = active;
    get('save').disabled = active || !valid;
    get('save').textContent = active ? '保存中…' : '保存修改';
    get('close').disabled = active;
    historyButtons();
    if (body) body.inert = active;
  }
  function remember(stack, text) {
    stack.push({ text, beat });
    if (stack.length > Math.min(80, Math.floor(12000000 / text.length) + 1))
      stack.shift();
  }
  function update(next, typed = false) {
    model = next;
    valid = true;
    get('save').disabled = get('play').disabled = false;
    if (!typed) source.value = model.text;
    previousText = model.text;
    pending = null;
    get('row-beats').value = model.course.headers.TTROWBEAT ?? '';
    beat = typed
      ? model.atOffset(source.selectionStart)
      : Math.min(beat, model.end);
    get('title').textContent = model.document.headers.TITLE;
    get('info').textContent =
      DIFFICULTIES[model.course.difficulty] +
      ' ★' +
      model.course.level +
      '  ·  ' +
      model.course.statistics.totalCombo +
      ' 连击  ·  ' +
      model.bars.length +
      ' 小节' +
      (model.text === chart.text && !chart.dirty ? '' : '  ·  未保存');
    score.update(model);
    player.load(matchAudio(model.document));
    resize();
    controls();
    historyButtons();
    hint();
  }
  function applyText(text, typed = false, record = true) {
    pause();
    if (record && text === previousText) return;
    let draft;
    try {
      draft = parseDraft(text, chart.entry.path);
    } catch (error) {
      if (typed || !record) {
        if (record) {
          remember(undo, previousText);
          redo.length = 0;
        }
        previousText = text;
        valid = false;
        get('save').disabled = get('play').disabled = true;
        historyButtons();
      }
      status(error.message, true);
      return;
    }
    if (record) {
      remember(undo, previousText);
      redo.length = 0;
    }
    update(draft, typed);
  }
  function history(from, to) {
    const item = from.pop();
    if (!item) return;
    remember(to, previousText);
    beat = item.beat;
    source.value = item.text;
    applyText(item.text, false, false);
    if (!valid) switchView(true);
  }
  function edit(fn) {
    pause();
    if (!valid) {
      switchView(true);
      return;
    }
    menu.hidden = true;
    try {
      applyText(fn());
    } catch (error) {
      status(error.message, true);
    }
  }
  function setting(container, title, value, callback, clear) {
    const id = container.id + '-' + container.childElementCount;
    const input = element('input', {
      id,
      value,
      'aria-label': title,
      autocomplete: 'off',
    });
    const form = element('form', { className: 'edit-setting' }, [
      element('label', { text: title, htmlFor: id }),
      input,
      element('button', { text: '应用', type: 'submit' }),
    ]);
    if (clear) {
      const reset = element('button', {
        text: '×',
        type: 'button',
        title: '移除此处指令',
      });
      reset.onclick = clear;
      form.append(reset);
    }
    form.onsubmit = (e) => {
      e.preventDefault();
      callback(input.value.trim());
    };
    container.append(form);
  }
  function controls(container = get('controls')) {
    container.replaceChildren();
    const pos = beat;
    get('break').textContent = hasBreak(model, pos) ? '取消换行' : '此处换行';
    get('break').disabled = pos <= 1e-7 || pos >= model.end - 1e-7;
    const bar = model.barAt(pos);
    const events = model.commands.filter((e) => e.beat <= pos + 1e-7);
    for (const [name, label, initial] of [
      ['SCROLL', 'HS · 卷速', 1],
      ['BPMCHANGE', 'BPMCHANGE', model.document.headers.BPM],
    ]) {
      const last = events.findLast((e) => e.command === name);
      const change = (value) =>
        edit(() => {
          if (value !== null && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value))
            throw Error('请输入数值。');
          return setCommand(model, pos, name, value);
        });
      setting(
        container,
        label,
        last?.value ?? initial,
        change,
        last && Math.abs(last.beat - pos) < 1e-7 ? () => change(null) : null,
      );
    }
    setting(container, '拍号 · 从这里开始', bar.meter, (value) =>
      edit(() => changeMeter(model, pos, value)),
    );
    const gogo = events.findLast((e) => e.command.startsWith('GOGO'));
    const active = gogo?.command === 'GOGOSTART';
    const atBoundary = gogo && Math.abs(gogo.beat - pos) < 1e-7;
    const toggle = element('button', {
      className: 'edit-toggle' + (active ? ' active' : ''),
      text: atBoundary ? '移除此区间' : active ? '结束 GGT' : '开始 GGT',
    });
    toggle.onclick = () => edit(() => toggleGogo(model, pos));
    container.append(
      element('div', { className: 'edit-setting' }, [
        element('label', { text: 'GGT · ' + (active ? '开启' : '关闭') }),
        toggle,
      ]),
    );
  }
  function showMenu(event, pos) {
    event.preventDefault();
    if (pos === null || !valid) return;
    seek(snap(model, pos, grid()), false);
    controls(menu);
    const erase = element('button', { text: '擦除音符' });
    erase.onclick = () => edit(() => placeNote(model, beat, '0'));
    menu.prepend(
      element('strong', {
        text:
          get('position').textContent + ' · ' + formatTime(model.timeAt(beat)),
      }),
    );
    const lineBreak = element('button', {
      text: get('break').textContent,
      disabled: get('break').disabled,
    });
    lineBreak.onclick = () => edit(() => toggleBreak(model, beat));
    menu.append(lineBreak, erase);
    menu.hidden = false;
    menu.style.left =
      Math.max(4, Math.min(event.clientX, innerWidth - menu.offsetWidth - 8)) +
      'px';
    menu.style.top =
      Math.max(
        4,
        Math.min(event.clientY, innerHeight - menu.offsetHeight - 8),
      ) + 'px';
  }
  function choose(symbol) {
    tool = symbol;
    pending = null;
    for (const btn of get('tools').children)
      btn.setAttribute('aria-pressed', String(btn.dataset.note === tool));
    if (valid) hint();
    drawLane();
  }
  function place(pos, symbol) {
    if (!valid) return;
    if (pending) {
      const { beat: start, symbol: kind } = pending;
      let hits = 5;
      if (kind === '7') {
        const count = prompt('气球打数', '5');
        if (count === null) return;
        hits = Number(count);
      }
      edit(() => placeNote(model, start, kind, pos, hits));
    } else if ('567'.includes(symbol)) {
      pending = { beat: pos, symbol };
      status('已选起点，请在右侧轨道选择终点。按 Esc 取消。');
      drawLane();
    } else {
      const exists = model.notes.some(
        (n) => n.symbol === symbol && Math.abs(n.beat - pos) < 1e-7,
      );
      const before = model;
      edit(() => placeNote(model, pos, exists ? '0' : symbol));
      if (!exists && model !== before) player.preview(symbol);
    }
  }
  function close() {
    if (saving) return;
    if (source.value !== chart.text && !confirm('放弃尚未保存的修改？')) return;
    dialog.close();
  }
  on(dialog, 'pointerdown', (event) => {
    if (!menu.contains(event.target)) menu.hidden = true;
  });
  on(dialog, 'cancel', (event) => {
    event.preventDefault();
    if (saving) return;
    if (!menu.hidden) menu.hidden = true;
    else if (pending) choose(tool);
    else close();
  });
  on(dialog, 'close', () => {
    saving = false;
    pause();
    controller.abort();
    observer.disconnect();
    player.dispose();
    if (body) body.inert = false;
    get('save').textContent = '保存修改';
    get('close').disabled = false;
    get('pages').replaceChildren();
    get('tools').replaceChildren();
    get('controls').replaceChildren();
    menu.hidden = true;
    menu.replaceChildren();
    source.value = '';
  });
  on(get('save'), 'click', async () => {
    if (!valid || saving) return;
    pause();
    if (model.text === chart.text && !chart.dirty) {
      dialog.close();
      return;
    }
    setSaving(true);
    status('正在保存…');
    try {
      const pendingSave = save({
        text: model.text,
        document: model.document,
        course: model.course,
      });
      if (pendingSave && typeof pendingSave.then === 'function')
        await pendingSave;
    } catch (error) {
      if (signal.aborted) return;
      setSaving(false);
      status(
        typeof error?.message === 'string' && error.message
          ? error.message
          : String(error || '保存失败，请重试。'),
        true,
      );
      return;
    }
    if (signal.aborted) return;
    saving = false;
    dialog.close();
  });
  on(get('close'), 'click', close);
  on(get('show-score'), 'click', () => switchView(false));
  on(get('show-text'), 'click', () => switchView(true));
  on(get('undo'), 'click', () => {
    if (!saving) history(undo, redo);
  });
  on(get('redo'), 'click', () => {
    if (!saving) history(redo, undo);
  });
  on(get('rewind'), 'click', () => seek(0));
  on(get('play'), 'click', () => {
    if (playing) seek(current());
    else play();
  });
  on(soundsToggle, 'change', () => {
    player.setSoundsEnabled(soundsToggle.checked);
  });
  on(get('rate'), 'change', () => {
    player.setRate(Number(get('rate').value));
  });
  on(get('layout'), 'submit', (e) => {
    e.preventDefault();
    edit(() => setRowBeats(model, get('row-beats').value));
  });
  on(get('break'), 'click', () => edit(() => toggleBreak(model, beat)));
  on(source, 'input', () => applyText(source.value, true));
  const syncCaret = () => {
    if (valid && !playing) seek(model.atOffset(source.selectionStart));
  };
  on(source, 'click', () => {
    pause();
    syncCaret();
  });
  on(source, 'keyup', syncCaret);
  on(area, 'click', (e) => {
    const pos = score.locate(e);
    if (pos !== null) seek(snap(model, pos, grid()), false);
  });
  on(area, 'contextmenu', (e) => showMenu(e, score.locate(e)));
  on(wave, 'click', (e) => {
    const frac =
      (e.clientX - wave.getBoundingClientRect().left) / wave.clientWidth;
    const start = model.timeAt(0);
    seek(
      snap(
        model,
        model.beatAt(start + frac * (model.timeAt(model.end) - start)),
        grid(),
      ),
    );
  });
  const lanePos = (e) => {
    const { focus, scale } = metrics();
    return snap(
      model,
      beat + (e.clientX - lane.getBoundingClientRect().left - focus) / scale,
      grid(),
    );
  };
  on(lane, 'contextmenu', (e) => showMenu(e, lanePos(e)));
  on(lane, 'pointerdown', (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, beat, scale: metrics().scale, moved: false };
    lane.setPointerCapture(e.pointerId);
  });
  on(lane, 'pointermove', (e) => {
    if (
      drag &&
      lane.hasPointerCapture(e.pointerId) &&
      (drag.moved || Math.abs(drag.x - e.clientX) > 5)
    ) {
      drag.moved = true;
      hover = null;
      seek(snap(model, drag.beat + (drag.x - e.clientX) / drag.scale, grid()));
    } else if (!playing) {
      hover = lanePos(e);
      drawLane();
    }
  });
  on(lane, 'pointercancel', () => {
    drag = null;
  });
  on(lane, 'mouseleave', () => {
    hover = null;
    drawLane();
  });
  on(lane, 'click', (e) => {
    if (drag?.moved) {
      drag = null;
      return;
    }
    drag = null;
    const pos = lanePos(e);
    if (
      e.shiftKey ||
      Math.abs(e.offsetY - lane.clientHeight * 0.54) > lane.clientHeight * 0.22
    )
      seek(pos);
    else {
      if (playing) seek(current());
      place(pos, tool);
    }
  });
  on(
    lane,
    'wheel',
    (e) => {
      e.preventDefault();
      const delta = e.deltaX || e.deltaY;
      const step = 4 / grid();
      seek(
        snap(
          model,
          beat +
            Math.sign(delta) *
              Math.max(step, Math.abs(delta) / metrics().scale),
          grid(),
        ),
      );
    },
    { passive: false },
  );
  on(scroll, 'scroll', () => {
    if (Math.abs(expectedScroll - scroll.scrollLeft) > 0.5)
      seek(snap(model, scroll.scrollLeft / scrollScale(), grid()));
  });
  on(get('zoom'), 'input', resize);
  on(get('zoom'), 'dblclick', () => {
    get('zoom').value = '100';
    resize();
  });
  on(get('grid'), 'change', () => seek(current()));
  on(dialog, 'keydown', (e) => {
    if (saving) {
      e.preventDefault();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      get('save').click();
      return;
    }
    if (e.isComposing || e.target.matches('input,select,textarea')) return;
    const key = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (key === 'z' && !e.shiftKey) history(undo, redo);
      else if (key === 'y' || key === 'z') history(redo, undo);
      else return;
    } else if (key === ' ') get('play').click();
    else if (key === 'arrowright' || key === 'arrowleft')
      seek(current() + ((key === 'arrowright' ? 1 : -1) * 4) / grid());
    else if (key === 'delete' || key === 'backspace')
      edit(() => placeNote(model, current(), '0'));
    else if (/^[0-7]$/.test(key)) {
      pause();
      if (!pending) choose(key);
      place(current(), key);
      if (valid && !get('status').classList.contains('error'))
        seek(current() + 4 / grid());
    } else return;
    e.preventDefault();
  });
  get('tools').replaceChildren(
    ...tools.map((name, i) => {
      const symbol = String(i);
      const icon = element('i');
      icon.style.backgroundColor = noteColor(symbol);
      const btn = element('button', { title: name }, [
        ...(i ? [icon] : []),
        name,
        element('kbd', { text: symbol }),
      ]);
      btn.dataset.note = symbol;
      btn.onclick = () => choose(symbol);
      return btn;
    }),
  );
  const observer = new ResizeObserver(resize);
  const draft = parseDraft(chart.text, chart.entry.path);
  if (body) body.inert = false;
  get('save').textContent = '保存修改';
  get('close').disabled = false;
  dialog.showModal();
  get('play').textContent = '▶ 播放';
  get('play').focus();
  update(draft);
  switchView(false);
  choose('1');
  for (const node of [lane, wave, area]) observer.observe(node);
}
