import { batchFile, nameStem } from './formats/export.js';
import {
  DRAW_ROW_HEIGHT,
  DRAW_WIDTH,
  ROWS_PER_SEGMENT,
  drawDonscore,
  layoutDonscore,
} from './tja/donscore.js';
import { allowPaint, byId, downloadFile, element } from './ui.js';

export const DIFFICULTIES = {
  Easy: '简单',
  Normal: '普通',
  Hard: '困难',
  Oni: '鬼',
  Edit: '里鬼',
};

const palette = {
  paper: '#ffffff',
  ink: '#232b37',
  muted: '#545e6d',
  don: '#e95742',
  kat: '#43a9e2',
  roll: '#e3ad36',
  balloon: '#ed8e46',
  gogo: '#fde8d7',
  line: '#bac4d2',
};
const preview = byId('preview');
const pages = byId('preview-pages');
const status = byId('preview-status');
const save = byId('save-preview');
let active;
let observer;

function portions(rows, length) {
  const chunks = [];
  for (let index = 0; index < rows.length; index += length)
    chunks.push(rows.slice(index, index + length));
  return chunks;
}

export function openPreview(chart) {
  const { course, document } = chart;
  const rows = layoutDonscore(course, Number(document.headers.BPM));
  active = { chart, rows };
  byId('preview-title').textContent = document.headers.TITLE;
  const stats = course.statistics;
  byId('preview-info').textContent =
    `${DIFFICULTIES[course.difficulty]} · ★${course.level} · ${course.measures.length} 小节 · ${stats.totalCombo} 连击`;
  pages.replaceChildren();
  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const { target, isIntersecting } = entry;
        if (isIntersecting && !target.firstChild) {
          const canvas = element('canvas', {
            role: 'img',
            'aria-label': `谱面图第 ${Number(target.dataset.index) + 1} 段`,
          });
          drawDonscore(canvas, segments[Number(target.dataset.index)], palette);
          target.append(canvas);
        } else if (!isIntersecting && target.firstChild) {
          target.firstChild.width = 0;
          target.replaceChildren();
        }
      }
    },
    { root: preview, rootMargin: '220px' },
  );
  const segments = portions(rows, ROWS_PER_SEGMENT);
  segments.forEach((segment, index) => {
    const page = element('div', { className: 'preview-page' });
    page.dataset.index = index;
    page.style.aspectRatio = `${DRAW_WIDTH} / ${segment.length * DRAW_ROW_HEIGHT}`;
    pages.append(page);
    observer.observe(page);
  });
  status.hidden = true;
  save.disabled = rows.length === 0;
  preview.showModal();
  preview.scrollTop = 0;
  pages.scrollLeft = 0;
}

byId('close-preview').addEventListener('click', () => preview.close());
preview.addEventListener('close', () => {
  observer?.disconnect();
  pages.replaceChildren();
  active = null;
});

async function png(rows) {
  const canvas = document.createElement('canvas');
  drawDonscore(canvas, rows, palette);
  try {
    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, 'image/png'),
    );
    if (!blob) throw new Error('无法保存谱面图。');
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    canvas.width = 0;
  }
}

save.addEventListener('click', async () => {
  const session = active;
  if (!session?.rows.length) return;
  save.disabled = true;
  status.hidden = false;
  status.textContent = '正在生成谱面图…';
  await allowPaint();
  try {
    const { chart, rows } = session;
    const stem = nameStem(
      `${chart.document.headers.TITLE}-${chart.course.difficulty}`,
    );
    // Keep individual images inside mobile canvas limits.
    const segments = portions(rows, 32);
    const files = [];
    for (const [index, segment] of segments.entries()) {
      if (active !== session) return;
      const suffix = segments.length > 1 ? `-${index + 1}` : '';
      files.push({ name: `${stem}${suffix}.png`, bytes: await png(segment) });
    }
    if (active !== session) return;
    downloadFile(batchFile(files, `${stem}-谱面图.zip`));
    status.textContent = '谱面图已生成。';
  } catch (error) {
    if (active === session) status.textContent = error.message;
  } finally {
    if (active === session) save.disabled = false;
  }
});
