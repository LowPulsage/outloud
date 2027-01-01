// Mood per speaker, estimated from the words of their recent sentences.
let worker = null, state = 'off', progress = 0, nextId = 0;
let sentences = []; // { id, code, en, score, sent }
let notify = () => {};

export function startMood(onChange) {
  notify = onChange;
  if (worker) return;
  state = 'loading'; progress = 0;
  worker = new Worker(new URL('./mood-worker.js', import.meta.url), { type: 'module' });
  const fail = () => { stopMood(); state = 'error'; notify(state); };
  worker.onerror = fail;
  worker.onmessage = ({ data }) => {
    if (data.type === 'error') return fail();
    if (data.type === 'progress') { if (data.value === progress) return; progress = data.value; }
    if (data.type === 'ready') { state = 'ready'; sentences.forEach(send); }
    if (data.type === 'score') { const s = sentences.find(s => s.id === data.id); if (s) s.score = data.value; }
    notify(state);
  };
}
export function stopMood() {
  worker?.terminate(); worker = null; state = 'off';
  for (const s of sentences) if (s.score == null) s.sent = false;
}
export const clearMood = () => { sentences = []; };

function send(s) {
  if (state !== 'ready' || !s.en || s.sent) return;
  s.sent = true;
  worker.postMessage({ id: s.id, text: s.en });
}
/** Returns a function to call with the English text once it is known. */
export function trackMood(code) {
  const s = { id: nextId++, code, en: null, score: null, sent: false };
  sentences.push(s);
  return en => { if (!s.en) { s.en = en; send(s); } };
}

/** Weighted average of the last five scores; the newest counts most. */
export function average(scores) {
  let sum = 0, weight = 0;
  scores.slice(-5).reverse().forEach((v, i) => { const w = 0.7 ** i; sum += v * w; weight += w; });
  return weight ? sum / weight : null;
}
export function moodOf(code, pairHasEnglish) {
  if (!pairHasEnglish) return { label: 'Mood needs English' };
  if (state === 'loading') return { label: progress ? `Mood loading ${progress}%` : 'Mood loading' };
  const avg = average(sentences.filter(s => s.code === code && s.score != null).map(s => s.score));
  if (avg === null) return { label: 'No mood yet' };
  const key = avg > 0.25 ? 'positive' : avg < -0.25 ? 'negative' : 'neutral';
  return { key, label: `Sounds ${key}` };
}
