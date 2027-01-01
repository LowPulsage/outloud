// Scores English sentences from -1 (negative) to 1 (positive), on this device.
// Runs in a worker so loading and scoring never freeze the page.
// Model: CardiffNLP twitter-roberta-base-sentiment-latest (CC BY 4.0), ONNX by Xenova.
const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.4.0';
const MODEL = 'Xenova/twitter-roberta-base-sentiment-latest';
const REVISION = 'f3ec4d0925f90c3ca7ee7814f52d6ee7cf180445';

const ready = (async () => {
  const { pipeline } = await import(LIB);
  const classify = await pipeline('text-classification', MODEL, {
    revision: REVISION, dtype: 'q8', device: 'wasm',
    progress_callback: p => {
      if (p.status === 'progress' && p.file?.endsWith('.onnx')) postMessage({ type: 'progress', value: Math.round(p.progress) });
    },
  });
  postMessage({ type: 'ready' });
  return classify;
})();
ready.catch(e => postMessage({ type: 'error', message: String(e) }));

onmessage = async ({ data: { id, text } }) => {
  try {
    const classify = await ready;
    const out = await classify(text, { top_k: null, truncation: true });
    const p = Object.fromEntries(out.map(x => [x.label, x.score]));
    postMessage({ type: 'score', id, value: p.positive - p.negative });
  } catch { /* leave this sentence unscored */ }
};
