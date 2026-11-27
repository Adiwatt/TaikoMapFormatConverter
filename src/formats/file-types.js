export const CHART_EXTENSION = /\.(tja|mc|osu)$/i;
export const AUDIO_EXTENSION = /\.(mp3|wav|flac|ogg)$/i;
export const IMAGE_EXTENSION = /\.(png|jpe?g|webp)$/i;
export const ARCHIVE_EXTENSION = /\.(zip|mcz|osz)$/i;

export const UPLOAD_LIMITS = {
  entries: 200,
  zipBytes: 100 * 1024 * 1024,
  expandedBytes: 200 * 1024 * 1024,
  audioSeconds: 480,
};

export function extension(path) {
  return path.split('.').at(-1).toLowerCase();
}
