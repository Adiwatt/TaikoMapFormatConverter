import { openEditor } from './editor.js';
import { palette } from './chart-style.js';

// A fresh srcdoc frame per edit session keeps the two applications' styles
// separate. Only the host's theme tokens and selected draft cross this boundary.
window.startEditor = (chart, audio, save, close, createPlayback) => {
  const theme = parent.getComputedStyle(parent.document.documentElement);
  const color = (token) => theme.getPropertyValue('--' + token).trim();
  const root = document.documentElement;
  root.style.colorScheme = theme.colorScheme;
  root.style.fontFamily = parent.getComputedStyle(
    parent.document.body,
  ).fontFamily;
  root.style.setProperty('--editor-scrim', color('scrim'));
  root.style.background = color('paper');
  const tokens = {
    ink: 'ink',
    muted: 'muted',
    quiet: 'muted',
    panel: 'slot-surface',
    field: 'paper',
    line: 'border',
    'surface-hover': 'slot-middle',
    accent: 'accent',
    'accent-hover': 'ink',
    'accent-light': 'slot-middle',
    'accent-line': 'accent',
    danger: 'error-ink',
  };
  for (const [name, token] of Object.entries(tokens))
    root.style.setProperty('--' + name, color(token));
  const ink = color('ink'),
    muted = color('muted'),
    accent = color('accent');
  const line = color('border'),
    paper = color('chart-paper');
  const tint = (amount) =>
    'color-mix(in srgb, ' +
    color('chart-kat') +
    ' ' +
    amount +
    '%, ' +
    paper +
    ')';
  Object.assign(palette, {
    ink,
    muted,
    line,
    paper,
    accent,
    don: color('chart-don'),
    kat: color('chart-kat'),
    roll: color('chart-roll'),
    balloon: color('chart-balloon'),
    gogo: color('chart-gogo'),
    active: tint(24),
    caret: tint(48),
    progress: color('chart-kat'),
    gogoEdge: color('chart-roll'),
    textPaper: paper,
    track: color('paper'),
    grid: color('slot-middle'),
    bar: muted,
    division: color('slot-mark'),
    subdivision: line,
    event: accent,
    outline: ink,
    balloonInk: ink,
    hover: muted,
    head: accent,
    wavePaper: color('slot-middle'),
    played: accent,
    wave: color('slot-mark'),
  });
  for (const button of document.querySelectorAll('.button.primary'))
    button.style.color = color('paper');
  const dialog = document.getElementById('editor');
  const saveButton = document.getElementById('edit-save');
  if (saveButton) saveButton.title = chart.saveTitle ?? '应用到当前稿件';
  openEditor(
    chart,
    ({ text }) => save(text),
    () => audio,
    createPlayback,
  );
  dialog.addEventListener('close', close, { once: true });
};
