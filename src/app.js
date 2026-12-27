import {
  CHART_TARGETS,
  batchFile,
  chartPackageExtension,
  exportChart,
  nameStem,
  packChartBatch,
} from './formats/export.js';
import { UPLOAD_LIMITS } from './formats/file-types.js';
import { matchMedia, readCharts, readFiles } from './formats/import.js';
import { DEFAULT_CONDITIONS, RANK_METRICS } from './dojo/conditions.js';
import { DOJO_TARGETS, dojoExporter } from './dojo/export.js';
import { DOJO_RANKS } from './dojo/ranks.js';
import { DIFFICULTIES, openPreview } from './preview.js';
import { allowPaint, byId, downloadFile, element } from './ui.js';

const state = {
  mode: 'convert',
  busy: false,
  loaded: false,
  entries: [],
  parsed: [],
  charts: [],
  errors: [],
  selected: new Set(),
  difficulties: new Set(Object.keys(DIFFICULTIES)),
  targets: { convert: new Set(['tja']), dojo: new Set(['opentaiko']) },
  exportNames: { convert: '', dojo: '' },
  songs: ['', '', ''],
  conditions: structuredClone(DEFAULT_CONDITIONS),
};
const outputCap = 360 * 1024 * 1024;
let identity = 0;
const nextId = () => String(++identity);
const files = byId('files');
const choose = byId('choose-label');
const drop = byId('drop-zone');
const workspace = byId('workspace');
const list = byId('chart-list');
const status = byId('export-status');
const download = byId('download');
const exportButton = byId('export');
const exportErrors = byId('export-errors');
const rank = byId('rank');
const rankName = byId('rank-name');
const exportName = byId('export-name');
const dojoEncoding = byId('dojo-encoding');
let encodingChosen = false;
const modeInputs = [...document.querySelectorAll('[name=mode]')];
const inDojo = () => state.mode === 'dojo';
const targets = () => state.targets[state.mode];
const formats = () => (inDojo() ? DOJO_TARGETS : CHART_TARGETS);
const visibleCharts = () =>
  inDojo()
    ? state.charts
    : state.charts.filter(({ course }) =>
        state.difficulties.has(course.difficulty),
      );
function selectedCharts(charts = visibleCharts()) {
  // Set iteration keeps the order in which charts were checked.
  const visible = new Map(charts.map((chart) => [chart.id, chart]));
  return [...state.selected].map((id) => visible.get(id)).filter(Boolean);
}

function dojoSongs() {
  return state.songs.map((id) => state.charts.find((chart) => chart.id === id));
}

function suggestedName(chart) {
  const fallback = inDojo() ? '段位导出' : '谱面导出';
  return nameStem(chart?.document.headers.TITLE || fallback);
}

function downloadName(filename, firstChart) {
  const suffix = filename.slice(filename.lastIndexOf('.'));
  const custom = exportName.value.trim();
  const stem = custom.toLowerCase().endsWith(suffix)
    ? custom.slice(0, -suffix.length).trim()
    : custom;
  return (stem ? nameStem(stem) : suggestedName(firstChart)) + suffix;
}

const option = (value, text, disabled = false) =>
  element('option', { value, text, disabled });

for (const item of DOJO_RANKS) rank.append(option(item.id, item.label));
rank.value = 'dan-1';

function renderErrors(container, errors) {
  container.replaceChildren(
    ...errors.map(({ path, message }) =>
      element('li', {}, [element('strong', { text: path }), `　${message}`]),
    ),
  );
}

function clearExport() {
  if (download.hasAttribute('href')) URL.revokeObjectURL(download.href);
  download.removeAttribute('href');
  download.hidden = status.hidden = exportErrors.hidden = true;
  exportErrors.replaceChildren();
}

function renderLibrary() {
  const { charts, errors } = state;
  workspace.hidden = !state.loaded;
  byId('settings').hidden = !charts.length;
  const matched = charts.filter(({ audio }) => !!audio).length;
  byId('library-count').textContent =
    `${charts.length} 张谱面 · ${matched} 张已匹配音源`;
  byId('import-errors').hidden = !errors.length;
  byId('import-errors').open = !charts.length;
  byId('import-error-summary').textContent = `${errors.length} 项导入失败`;
  renderErrors(byId('import-error-list'), errors);
  renderDifficulties();
  renderChartList();
}

function renderChartList() {
  const charts = visibleCharts();
  const empty = byId('empty-charts');
  empty.hidden = !!charts.length;
  empty.textContent = state.charts.length
    ? '当前难度筛选下没有谱面。'
    : '还没有可用谱面。';
  list.replaceChildren(
    ...charts.map((chart) => {
      const title = chart.document.headers.TITLE;
      const details = element('span', { className: 'chart-details' }, [
        element('span', { className: 'chart-title', text: title }),
        element('span', { className: 'chart-meta' }, [
          `${DIFFICULTIES[chart.course.difficulty]} ★${chart.course.level} · ${chart.type.toUpperCase()}`,
          chart.audio ? '' : ' · 缺少音源',
          chart.edited ? ' · 已编辑' : '',
          element('span', {
            className: 'chart-path',
            text: ` · ${chart.label}`,
            title: chart.label,
          }),
        ]),
      ]);
      const checkbox = element('input', {
        type: 'checkbox',
        value: chart.id,
        checked: state.selected.has(chart.id),
      });
      const label = inDojo()
        ? details
        : element('label', { className: 'chart-label' }, [checkbox, details]);
      const preview = element('button', {
        type: 'button',
        className: 'button quiet',
        text: '预览',
        'aria-label': `预览 ${title} ${DIFFICULTIES[chart.course.difficulty]}`,
      });
      preview.dataset.preview = chart.id;
      const edit = element('button', {
        type: 'button',
        className: 'button subtle',
        text: '编辑',
        'aria-label': `编辑 ${title} ${DIFFICULTIES[chart.course.difficulty]}`,
      });
      edit.dataset.edit = chart.id;
      return element('li', {}, [label, edit, preview]);
    }),
  );
}

function renderDifficulties() {
  const available = new Set(
    state.charts.map(({ course }) => course.difficulty),
  );
  byId('difficulties').replaceChildren(
    ...Object.entries(DIFFICULTIES)
      .filter(([key]) => available.has(key))
      .map(([key, label]) => selectionChip(key, label, state.difficulties)),
  );
}

function selectionChip(key, label, selected) {
  return element('label', { className: 'target' }, [
    element('input', {
      type: 'checkbox',
      value: key,
      checked: selected.has(key),
    }),
    label,
  ]);
}

function renderSongSlots() {
  const slots = state.songs.map((id, index) => {
    const select = element('select', { value: id }, [
      option('', '请选择谱面'),
      ...state.charts.map((chart) =>
        option(
          chart.id,
          `${chart.document.headers.TITLE} · ${DIFFICULTIES[chart.course.difficulty]} ★${chart.course.level}${chart.audio ? '' : ' · 缺少音源'} · ${chart.label}`,
          state.songs.some(
            (song, position) => position !== index && song === chart.id,
          ),
        ),
      ),
    ]);
    select.value = id;
    select.dataset.song = index;
    return element('label', { className: 'field' }, [
      `曲 ${index + 1}`,
      select,
    ]);
  });
  byId('song-slots').replaceChildren(...slots);
}

function renderTargets() {
  const labels = Object.entries(formats()).map(([key, format]) => {
    const extension = (format.extension ?? key).toUpperCase();
    const label =
      key === 'tja' ? format.label : `${format.label} · ${extension}`;
    return selectionChip(key, label, targets());
  });
  byId('targets').replaceChildren(...labels);
}

function renderConditions() {
  const { conditions } = state;
  const rows = conditions.map((condition, index) => {
    const spec = RANK_METRICS[condition.metric];
    const metric = element(
      'select',
      {},
      Object.entries(RANK_METRICS).map(([key, { label }]) =>
        option(
          key,
          label,
          conditions.some((item) => item !== condition && item.metric === key),
        ),
      ),
    );
    metric.value = condition.metric;
    metric.dataset.field = 'metric';
    const scope = element(
      'select',
      { disabled: condition.metric === 'gauge' },
      [
        option('total', condition.metric === 'gauge' ? '最终' : '全段'),
        option('each', '逐曲'),
      ],
    );
    scope.value = condition.scope;
    scope.dataset.field = 'scope';
    const remove = element('button', {
      type: 'button',
      className: 'button quiet',
      text: '移除',
      'aria-label': `移除${spec.label}条件`,
      disabled: conditions.length === 1,
    });
    remove.dataset.remove = index;
    const fields = element('div', { className: 'condition-top' }, [
      element('label', { className: 'field' }, ['指标', metric]),
      element('label', { className: 'field' }, ['范围', scope]),
      remove,
    ]);
    const compare = spec.direction === 'gte' ? '≥' : '≤';
    const thresholds = condition.values.map((_, position) => {
      const inputs = [
        ['values', '普通'],
        ['goldValues', '金合格'],
      ].map(([field, label]) => {
        const input = element('input', {
          type: 'number',
          min: 0,
          max: spec.max,
          step: 1,
          value: condition[field][position] ?? '',
        });
        input.dataset.field = field;
        input.dataset.position = position;
        const prefix = condition.scope === 'each' ? `曲 ${position + 1} ` : '';
        return element('label', { className: 'field' }, [
          `${prefix}${label} ${compare}`,
          input,
        ]);
      });
      return element('div', { className: 'thresholds' }, inputs);
    });
    const row = element('div', { className: 'condition' }, [
      fields,
      ...thresholds,
    ]);
    row.dataset.condition = index;
    return row;
  });
  byId('condition-list').replaceChildren(...rows);
  byId('condition-count').textContent = `${conditions.length} 项`;
  byId('add-condition').disabled =
    conditions.length >= Object.keys(RANK_METRICS).length;
}

function renderControls() {
  const dojo = inDojo();
  const visible = visibleCharts();
  const charts = dojo ? dojoSongs() : selectedCharts(visible);
  const selected = charts.filter(Boolean).length;
  rankName.placeholder = rank.selectedOptions[0].text;
  exportName.placeholder = suggestedName(charts[0]);
  byId('export-name-hint').textContent = dojo
    ? '留空使用曲 1 的标题，扩展名自动添加。'
    : '留空使用首张已选谱面的标题，扩展名自动添加。';
  const chosen = targets();
  const selectAll = byId('select-all');
  byId('selection-toolbar').hidden = dojo || !state.charts.length;
  byId('selected-count').textContent = `已选 ${selected} 张`;
  selectAll.disabled = state.busy || !visible.length;
  selectAll.checked = !!selected && selected === visible.length;
  selectAll.indeterminate = selected > 0 && selected < visible.length;
  byId('dojo-settings').hidden = !dojo;
  byId('difficulty-field').hidden = dojo;
  byId('convert-settings').hidden = dojo;
  byId('chart-encoding-field').hidden = !chosen.has('tja');
  byId('dojo-encoding-field').hidden =
    !dojo || !(chosen.has('opentaiko') || chosen.has('tnde'));
  byId('conditions-settings').hidden =
    !dojo || ![...chosen].some((key) => DOJO_TARGETS[key].conditions);

  const withAudio = byId('with-audio').checked;
  const packageHint = byId('package-hint');
  packageHint.hidden = dojo || !withAudio || !chosen.size;
  if (!packageHint.hidden) {
    const format = chartPackageExtension(chosen).toUpperCase();
    packageHint.textContent = `所有选中的谱面和已匹配的音源将打进一个 ${format} 压缩包。`;
  }
  let hint = '';
  let ready = !!chosen.size;
  if (!ready) hint = '请选择至少一种导出格式。';
  if (dojo) {
    if (charts.some((song) => !song)) {
      ready = false;
      hint = '请从已导入的谱面中选定曲 1、曲 2 和曲 3。';
    } else if (charts.some((song) => !song.audio)) {
      ready = false;
      hint = '请为缺少音源的曲目添加对应文件。';
    } else if (
      ready &&
      [...chosen].some((key) => !DOJO_TARGETS[key].conditions)
    ) {
      hint = 'osu!taiko 和 Malody 输出三曲连打谱面。';
    }
  } else if (!selected) {
    ready = false;
    hint = visible.length ? '请选择要导出的谱面。' : '请选择要导出的难度。';
  }
  byId('export-hint').textContent = hint;
  byId('export-hint').hidden = !hint;
  exportButton.disabled = !ready || state.busy;
  exportButton.textContent = dojo ? '合成并导出' : '导出谱面';
}

function renderUpload() {
  const title = byId('upload-title');
  title.textContent = state.loaded ? '拖放更多文件' : '拖放谱面或压缩包';
  byId('upload-help').textContent = inDojo()
    ? 'TJA、MC、OSU、ZIP、MCZ、OSZ，请一并添加三曲音源'
    : 'TJA、MC、OSU、ZIP、MCZ、OSZ，可同时添加音源';
  choose.textContent = state.loaded ? '添加文件' : '选择文件';
}

function setBusy() {
  state.busy = true;
  const controls = [
    files,
    ...modeInputs,
    ...workspace.querySelectorAll('button, input, select'),
  ];
  const disabled = controls.map((control) => control.disabled);
  controls.forEach((control) => {
    control.disabled = true;
  });
  return () => {
    state.busy = false;
    controls.forEach((control, index) => {
      control.disabled = disabled[index];
    });
    renderControls();
  };
}

async function importFiles(input) {
  if (state.busy || !input.length) return;
  clearExport();
  const done = setBusy();
  const progress = byId('import-progress');
  progress.hidden = false;
  progress.textContent = '正在读取文件…';
  try {
    await allowPaint();
    const existingSize = state.entries.reduce(
      (sum, entry) => sum + entry.bytes.length,
      0,
    );
    const remaining = UPLOAD_LIMITS.expandedBytes - existingSize;
    const { entries, errors } = await readFiles(
      input.slice(0, UPLOAD_LIMITS.entries),
      nextId,
      remaining,
      (index, total) => {
        progress.textContent = `正在读取 ${index} / ${total}…`;
      },
    );
    if (input.length > UPLOAD_LIMITS.entries) {
      errors.push({ path: '本次选择', message: '一次最多导入 200 个文件。' });
    }
    const parsed = readCharts(entries);
    state.errors.push(...errors, ...parsed.errors);
    state.entries.push(...entries);
    state.parsed.push(...parsed.charts);
    state.charts = matchMedia(state.parsed, state.entries);
    parsed.charts.forEach(({ id }) => state.selected.add(id));
  } catch (error) {
    state.errors.push({ path: '本次选择', message: error.message });
  } finally {
    done();
    progress.hidden = true;
    state.loaded = true;
    renderUpload();
    renderLibrary();
    renderSongSlots();
    renderControls();
  }
}

files.addEventListener('change', () => {
  importFiles([...files.files]);
  files.value = '';
});
const fileDrag = (event) => event.dataTransfer?.types.includes('Files');
window.addEventListener('dragover', (event) => {
  if (fileDrag(event)) event.preventDefault();
});
window.addEventListener('drop', (event) => {
  if (fileDrag(event)) event.preventDefault();
});
drop.addEventListener('dragover', (event) => {
  if (!fileDrag(event)) return;
  event.dataTransfer.dropEffect = state.busy ? 'none' : 'copy';
  if (!state.busy) drop.classList.add('is-dragging');
});
drop.addEventListener('dragleave', (event) => {
  if (!drop.contains(event.relatedTarget)) drop.classList.remove('is-dragging');
});
drop.addEventListener('drop', (event) => {
  if (!fileDrag(event)) return;
  drop.classList.remove('is-dragging');
  importFiles([...event.dataTransfer.files]);
});

modeInputs.forEach((input) =>
  input.addEventListener('change', () => {
    if (!input.checked) return;
    state.mode = input.value;
    exportName.value = state.exportNames[state.mode];
    clearExport();
    renderUpload();
    renderLibrary();
    renderTargets();
    renderControls();
  }),
);

byId('clear-files').addEventListener('click', () => {
  state.loaded = false;
  state.entries = [];
  state.parsed = [];
  state.charts = [];
  state.errors = [];
  state.selected.clear();
  state.difficulties = new Set(Object.keys(DIFFICULTIES));
  state.songs.fill('');
  state.exportNames = { convert: '', dojo: '' };
  exportName.value = '';
  rankName.value = '';
  if (!encodingChosen) dojoEncoding.value = 'shift_jis';
  clearExport();
  renderUpload();
  renderLibrary();
  renderSongSlots();
  renderControls();
  files.focus();
});

byId('select-all').addEventListener('change', ({ target }) => {
  for (const { id } of visibleCharts()) {
    if (target.checked) state.selected.add(id);
    else state.selected.delete(id);
  }
  list.querySelectorAll('input').forEach((input) => {
    input.checked = target.checked;
  });
  clearExport();
  renderControls();
});
list.addEventListener('change', ({ target }) => {
  if (target.checked) state.selected.add(target.value);
  else state.selected.delete(target.value);
  clearExport();
  renderControls();
});
list.addEventListener('click', async ({ target }) => {
  const button = target.closest('[data-edit]');
  if (button) {
    const edit = button.dataset.edit;
    button.disabled = true;
    try {
      const { openEditor } = await import('./editor.js');
      if (!button.isConnected || state.busy) return;
      const source = state.charts.find((chart) => chart.id === edit);
      openEditor(
        source,
        (draft) => {
          const parsed = state.parsed.find((chart) => chart.id === edit);
          Object.assign(parsed, draft, { edited: true });
          state.charts = matchMedia(state.parsed, state.entries);
          state.difficulties.add(parsed.course.difficulty);
          clearExport();
          renderLibrary();
          renderSongSlots();
          renderControls();
        },
        (document) =>
          matchMedia([{ ...source, document }], state.entries)[0].audio,
      );
    } catch (error) {
      const progress = byId('import-progress');
      progress.hidden = false;
      progress.textContent = '无法打开编辑器，请刷新后重试。' + error.message;
    } finally {
      button.disabled = false;
    }
    return;
  }
  const id = target.closest('[data-preview]')?.dataset.preview;
  const chart = state.charts.find((item) => item.id === id);
  if (chart) openPreview(chart);
});

byId('song-slots').addEventListener('change', ({ target }) => {
  state.songs[Number(target.dataset.song)] = target.value;
  for (const select of byId('song-slots').querySelectorAll('select')) {
    const index = Number(select.dataset.song);
    for (const item of select.options) {
      item.disabled =
        !!item.value &&
        state.songs.some(
          (song, position) => position !== index && song === item.value,
        );
    }
  }
  clearExport();
  renderControls();
});

byId('targets').addEventListener('change', ({ target }) => {
  if (target.checked) targets().add(target.value);
  else targets().delete(target.value);
  clearExport();
  renderControls();
});
byId('with-audio').addEventListener('change', () => {
  clearExport();
  renderControls();
});
byId('difficulties').addEventListener('change', ({ target }) => {
  if (target.checked) state.difficulties.add(target.value);
  else state.difficulties.delete(target.value);
  clearExport();
  renderChartList();
  renderControls();
});
rank.addEventListener('change', () => {
  clearExport();
  renderControls();
});
rankName.addEventListener('input', () => {
  // Custom names can contain characters outside Shift-JIS.
  if (!encodingChosen)
    dojoEncoding.value = rankName.value.trim() ? 'utf-8-bom' : 'shift_jis';
  clearExport();
});
dojoEncoding.addEventListener('change', () => {
  encodingChosen = true;
  clearExport();
});
byId('chart-encoding').addEventListener('change', clearExport);
exportName.addEventListener('input', () => {
  state.exportNames[state.mode] = exportName.value;
  clearExport();
});

const conditions = byId('condition-list');
conditions.addEventListener('input', ({ target }) => {
  if (target.type !== 'number') return;
  const index = Number(target.closest('[data-condition]').dataset.condition);
  state.conditions[index][target.dataset.field][
    Number(target.dataset.position)
  ] = target.value === '' ? null : target.valueAsNumber;
  clearExport();
});
conditions.addEventListener('change', ({ target }) => {
  if (target.tagName !== 'SELECT') return;
  const index = Number(target.closest('[data-condition]').dataset.condition);
  const condition = state.conditions[index];
  const field = target.dataset.field;
  condition[field] = target.value;
  if (condition.metric === 'gauge') condition.scope = 'total';
  const length = condition.scope === 'each' ? 3 : 1;
  for (const key of ['values', 'goldValues']) {
    condition[key] = Array.from(
      { length },
      (_, i) => condition[key][i] ?? condition[key][0],
    );
  }
  clearExport();
  renderConditions();
  conditions.children[index]
    .querySelector(`[data-field="${field}"]:not(:disabled)`)
    ?.focus();
});
conditions.addEventListener('click', ({ target }) => {
  const index = target.closest('[data-remove]')?.dataset.remove;
  if (index === undefined || state.conditions.length <= 1) return;
  state.conditions.splice(Number(index), 1);
  clearExport();
  renderConditions();
  byId('add-condition').focus();
});
byId('add-condition').addEventListener('click', () => {
  const metric = Object.keys(RANK_METRICS).find(
    (key) => !state.conditions.some((condition) => condition.metric === key),
  );
  if (!metric) return;
  state.conditions.push({
    metric,
    scope: 'total',
    values: [0],
    goldValues: [0],
  });
  clearExport();
  renderConditions();
  conditions.lastElementChild.querySelector('select').focus();
});

exportButton.addEventListener('click', async () => {
  if (state.busy) return;
  clearExport();
  const done = setBusy();
  const outputs = [];
  const errors = [];
  let outputSize = 0;
  status.hidden = false;
  status.textContent = '正在准备导出…';
  await allowPaint();
  try {
    const dojo = inDojo();
    const chosen = Object.keys(formats()).filter((key) => targets().has(key));
    const withAudio = !dojo && byId('with-audio').checked;
    const settings = { encoding: byId('chart-encoding').value };
    const jobs = [];
    const charts = dojo ? dojoSongs() : selectedCharts();
    if (dojo) {
      const selectedRank = DOJO_RANKS.find(({ id }) => id === rank.value);
      const label = rankName.value.trim();
      const make = dojoExporter(
        label ? { ...selectedRank, label, custom: true } : selectedRank,
        charts,
        { conditions: state.conditions },
        dojoEncoding.value,
      );
      for (const key of chosen)
        jobs.push({ label: DOJO_TARGETS[key].label, run: () => make(key) });
    } else {
      for (const chart of charts) {
        for (const key of chosen)
          jobs.push({
            chart,
            label: `${chart.label} · ${chart.course.difficulty} · ${CHART_TARGETS[key].label}`,
            run: () => exportChart(chart, key, settings),
          });
      }
    }
    for (const [index, job] of jobs.entries()) {
      if (dojo || index % 8 === 0) {
        status.textContent = `正在生成 ${index + 1} / ${jobs.length}…`;
        await allowPaint();
      }
      try {
        const output = await job.run();
        if (outputSize + output.bytes.length > outputCap)
          throw new Error('本次导出超过容量上限，请分批处理。');
        outputSize += output.bytes.length;
        outputs.push(withAudio ? { ...output, chart: job.chart } : output);
      } catch (error) {
        errors.push({ path: job.label, message: error.message });
      }
    }
    let summary = `已生成 ${outputs.length} 项`;
    if (outputs.length) {
      const file = withAudio
        ? packChartBatch(outputs, chosen, outputCap)
        : batchFile(outputs, dojo ? '段位导出.zip' : '谱面导出.zip');
      download.hidden = false;
      const name = downloadName(file.name, charts[0]);
      downloadFile({ ...file, name }, download);
      if (withAudio) {
        summary += '，已打包为 1 个压缩包';
        if (file.missingAudio)
          summary += `，${file.missingAudio} 张谱面缺少音源`;
      }
    }
    status.textContent = `${summary}${errors.length ? `，${errors.length} 项失败` : ''}。`;
  } catch (error) {
    status.textContent = '导出未完成。';
    errors.push({ path: '本次导出', message: error.message });
  } finally {
    renderErrors(exportErrors, errors);
    exportErrors.hidden = !errors.length;
    done();
  }
});

renderTargets();
renderConditions();
renderControls();
files.disabled = false;
