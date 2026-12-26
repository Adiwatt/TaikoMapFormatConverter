// The same two samples as yuradan's taiko player. Offline builds inline both.
const samples = ['./taiko/sounds/dong.wav', './taiko/sounds/ka.wav'];

export async function loadEditorHitSamples(context, signal) {
  const [donBuffer, kaBuffer] = await Promise.all(
    samples.map(async (url) => {
      const response = await fetch(url, { signal });
      if (!response.ok) throw Error('打音加载失败');
      return context.decodeAudioData(await response.arrayBuffer());
    }),
  );
  const copyMono = (buffer) => {
    const pcm = new Float32Array(buffer.length);
    buffer.copyFromChannel(pcm, 0);
    return pcm;
  };
  return {
    don: copyMono(donBuffer),
    ka: copyMono(kaBuffer),
  };
}
