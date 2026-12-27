import { generateRank } from './tja.js';
import { generateTaikonautsRank } from './taikonauts.js';
import {
  MEDLEY_SAMPLE_RATE,
  medleyMalody,
  medleyOsu,
  planMedley,
} from './medley.js';
import { decodeAudio, encodeOgg, isVorbis } from './audio.js';
import { nameStem, pack, textBytes, tjaBytes } from '../formats/export.js';
import { extension } from '../formats/file-types.js';

export const DOJO_TARGETS = {
  opentaiko: { label: 'OpenTaiko', extension: 'zip', conditions: true },
  tnde: { label: 'TNDE', extension: 'zip', conditions: true },
  taikonauts: { label: 'TaikoNauts', extension: 'zip', conditions: true },
  osu: { label: 'osu!taiko', extension: 'osz', conditions: false },
  malody: { label: 'Malody', extension: 'mcz', conditions: false },
};

function createPlate(label) {
  const canvas = document.createElement('canvas');
  canvas.width = 420;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#192029';
  ctx.fillRect(0, 0, 420, 128);
  ctx.strokeStyle = '#fcaf73';
  ctx.lineWidth = 4;
  ctx.strokeRect(9, 9, 402, 110);
  ctx.fillStyle = '#fff2e4';
  ctx.font = 'bold 60px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 210, 65);
  return new Promise((resolve, reject) =>
    canvas.toBlob(async (blob) => {
      if (!blob) {
        reject(new Error('无法生成段位牌子。'));
        return;
      }
      try {
        resolve(new Uint8Array(await blob.arrayBuffer()));
      } catch (error) {
        reject(error);
      }
    }, 'image/png'),
  );
}

export function dojoExporter(rank, charts, config, encoding) {
  if (charts.length !== 3 || new Set(charts.map(({ id }) => id)).size !== 3) {
    throw new Error('请选择三张不同的谱面。');
  }
  if (charts.some(({ audio }) => !audio))
    throw new Error('三曲都需要匹配到各自的音源。');
  const audioAssets = [
    ...new Map(charts.map(({ audio }) => [audio.id, audio])).values(),
  ];
  const ids = charts.map(({ audio }) =>
    audioAssets.findIndex(({ id }) => id === audio.id),
  );
  const sources = charts.map((chart, index) => {
    const headers = { ...chart.document.headers };
    delete headers.COVER;
    return {
      title: headers.TITLE,
      document: { ...chart.document, headers },
      audioVersionId: `song-${ids[index] + 1}`,
    };
  });
  const decoded = new Map();
  function pcm(asset) {
    if (!decoded.has(asset.id)) decoded.set(asset.id, decodeAudio(asset));
    return decoded.get(asset.id);
  }
  let separateAudio;
  const individualSongs = () =>
    (separateAudio ??= (async () => {
      const entries = [];
      for (const [index, asset] of audioAssets.entries()) {
        let bytes = asset.bytes;
        if (!isVorbis(bytes)) {
          const buffer = await pcm(asset);
          bytes = await encodeOgg(
            [buffer],
            [{ index: 0, start: 0, gain: 1 }],
            buffer.length,
          );
        }
        entries.push({ name: `song-${index + 1}.ogg`, bytes });
      }
      return entries;
    })());
  let medley;
  let stitchedAudio;
  const timeline = () =>
    (medley ??= (async () => {
      // Decode serially to avoid simultaneous large Web Audio allocations.
      const buffers = [];
      for (const asset of audioAssets) buffers.push(await pcm(asset));
      const plan = planMedley(
        sources,
        ids.map((id) => buffers[id].duration * 1000),
      );
      const placements = plan.songs.map((song, index) => ({
        index: ids[index],
        start: Math.round(song.audioStartSeconds * MEDLEY_SAMPLE_RATE),
        gain: Number(sources[index].document.headers.SONGVOL ?? 100) / 100,
      }));
      return { plan, buffers, placements };
    })());
  let plate;
  const artwork = () => (plate ??= createPlate(rank.label));

  return async (target) => {
    const format = DOJO_TARGETS[target];
    const name = `${nameStem(rank.label)}-${target}.${format.extension}`;
    let files;
    if (target === 'opentaiko' || target === 'tnde') {
      const { tja } = generateRank(rank, sources, config, target);
      const chart = tjaBytes(tja, encoding);
      files = [
        { name: 'dan.tja', bytes: chart },
        ...(rank.custom
          ? []
          : [{ name: 'Dan_Plate.png', bytes: await artwork() }]),
        ...(await individualSongs()),
      ];
    } else if (target === 'taikonauts') {
      const { dan, charts: chartFiles } = generateTaikonautsRank(
        rank,
        sources,
        config,
      );
      const folder = `dojo/${rank.id}`;
      files = [
        { name: 'dojo/dan.def', bytes: textBytes('#TITLE:段位道場\n') },
        {
          name: `${folder}/dan.json`,
          bytes: textBytes(JSON.stringify(dan, null, 2) + '\n'),
        },
        ...(dan.danPlatePath
          ? [{ name: `${folder}/${dan.danPlatePath}`, bytes: await artwork() }]
          : []),
        ...chartFiles.map(({ path, text }) => ({
          name: `${folder}/${path}`,
          bytes: textBytes(text),
        })),
        ...(await individualSongs()).map((file) => ({
          ...file,
          name: `${folder}/${file.name}`,
        })),
      ];
    } else {
      const { plan, buffers, placements } = await timeline();
      const lastCover = charts[2].cover;
      const cover = lastCover
        ? `cover.${extension(lastCover.path)}`
        : undefined;
      const options = { cover, version: rank.label };
      const text =
        target === 'osu'
          ? medleyOsu(rank.label, plan, options)
          : medleyMalody(rank.label, plan, options);
      stitchedAudio ??= encodeOgg(
        buffers,
        placements,
        Math.round(plan.durationSeconds * MEDLEY_SAMPLE_RATE),
      );
      files = [
        {
          name: target === 'osu' ? 'dan.osu' : 'dan.mc',
          bytes: textBytes(text),
        },
        { name: 'audio.ogg', bytes: await stitchedAudio },
        ...(cover ? [{ name: cover, bytes: lastCover.bytes }] : []),
      ];
    }
    return { name, bytes: pack(files) };
  };
}
