// Translation: Chrome's on-device Translator when available, otherwise the
// public MyMemory API. To use another provider, replace online().
const devices = new Map();
const cache = new Map();
const keyOf = (s, t) => `${s.code}>${t.code}`;
// The on-device API uses short codes ("zh" for Simplified Chinese).
const shortCode = l => (l.code === 'zh-CN' ? 'zh' : l.code);

/** Must be called from a tap: the browser may need to download a model. */
export function warmDevice(s, t) {
  const key = keyOf(s, t);
  if (!('Translator' in self) || devices.has(key)) return;
  devices.set(key, null);
  self.Translator.create({ sourceLanguage: shortCode(s), targetLanguage: shortCode(t) })
    .then(tr => devices.set(key, tr))
    .catch(() => devices.delete(key));
}
export const onDevice = (s, t) => !!devices.get(keyOf(s, t));

/** MyMemory accepts at most 500 bytes per request. */
export function chunk(text, max = 450) {
  const size = s => new TextEncoder().encode(s).length;
  const out = [];
  let cur = '';
  const add = piece => {
    if (size(cur + piece) <= max) { cur += piece; return; }
    if (cur.trim()) out.push(cur.trim());
    cur = piece;
  };
  for (const sentence of text.match(/[^.!?。！？]+[.!?。！？]*\s*|[.!?。！？]+\s*/g) || [text]) {
    if (size(sentence) <= max) { add(sentence); continue; }
    for (const word of sentence.match(/\S+\s*/g) || []) {
      if (size(word) <= max) add(word);
      else for (const ch of word) add(ch);
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

async function online(text, s, t) {
  const parts = await Promise.all(chunk(text).map(async q => {
    // onlyprivate skips crowd-submitted phrases, which are often wrong, and
    // leaves the neural translation.
    const url = 'https://api.mymemory.translated.net/get?' +
      new URLSearchParams({ q, langpair: `${s.code}|${t.code}`, mt: '1', onlyprivate: '1' });
    let res;
    try { res = await fetch(url, { signal: AbortSignal.timeout(12000), referrerPolicy: 'no-referrer' }); }
    catch { throw new Error(navigator.onLine ? 'The translation service didn’t respond.' : 'You’re offline.'); }
    const data = await res.json().catch(() => null);
    if (res.status === 429 || Number(data?.responseStatus) === 429)
      throw new Error('The free daily translation limit is used up.');
    if (!res.ok || Number(data?.responseStatus) !== 200 || !data.responseData?.translatedText)
      throw new Error('The translation service returned an error.');
    return new DOMParser().parseFromString(data.responseData.translatedText.replace(/</g, '&lt;'), 'text/html').body.textContent;
  }));
  return parts.join(' ');
}

export async function translate(text, s, t) {
  const key = keyOf(s, t) + text;
  if (cache.has(key)) return cache.get(key);
  let out;
  const device = devices.get(keyOf(s, t));
  if (device) { try { out = await device.translate(text); } catch { /* use online */ } }
  out ||= await online(text, s, t);
  if (cache.size > 300) cache.clear();
  cache.set(key, out);
  return out;
}

export const preview = (text, s, t) => devices.get(keyOf(s, t))?.translate(text);
