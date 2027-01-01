import { translate, warmDevice, onDevice, preview } from './translate.js';
import { startMood, stopMood, clearMood, trackMood, moodOf } from './mood.js';

// code = translation code, speech = recognition and voice locale
const LANGS = [
  ['ar','ar-SA','Arabic'],['bg','bg-BG','Bulgarian'],['zh-CN','zh-CN','Chinese'],['hr','hr-HR','Croatian'],
  ['cs','cs-CZ','Czech'],['da','da-DK','Danish'],['nl','nl-NL','Dutch'],['en','en-US','English'],
  ['fi','fi-FI','Finnish'],['fr','fr-FR','French'],['de','de-DE','German'],['el','el-GR','Greek'],
  ['he','he-IL','Hebrew'],['hi','hi-IN','Hindi'],['hu','hu-HU','Hungarian'],['id','id-ID','Indonesian'],
  ['it','it-IT','Italian'],['ja','ja-JP','Japanese'],['ko','ko-KR','Korean'],['no','nb-NO','Norwegian'],
  ['pl','pl-PL','Polish'],['pt','pt-BR','Portuguese'],['ro','ro-RO','Romanian'],['ru','ru-RU','Russian'],
  ['sk','sk-SK','Slovak'],['es','es-ES','Spanish'],['sv','sv-SE','Swedish'],['th','th-TH','Thai'],
  ['tr','tr-TR','Turkish'],['uk','uk-UA','Ukrainian'],['vi','vi-VN','Vietnamese'],
].map(([code, speech, name]) => ({ code, speech, name }));
const byCode = c => LANGS.find(l => l.code === c);
const $ = id => document.getElementById(id);
const other = side => (side === 'a' ? 'b' : 'a');

/* ---------- saved preferences ---------- */
const prefs = { a: 'uk', b: 'en', aloud: true, headphones: false, mood: false, rate: 1, voices: {} };
try { Object.assign(prefs, JSON.parse(localStorage.getItem('outloud') || '{}')); } catch { /* defaults */ }
if (!byCode(prefs.a) || !byCode(prefs.b) || prefs.a === prefs.b) { prefs.a = 'uk'; prefs.b = 'en'; }
const save = () => { try { localStorage.setItem('outloud', JSON.stringify(prefs)); } catch { /* private mode */ } };
const lang = side => byCode(prefs[side]);

/* ---------- state ---------- */
let want = null;       // side the user wants to listen to
let rec = null;        // running mic session: { side, live, stopping, stop, finish }
let granted = false;   // the mic has opened at least once
let hold = false;      // mic paused while the app is speaking
let retry = 0;
let notice = '';
let wake = null;
const panels = { a: document.querySelector('.side.a'), b: document.querySelector('.side.b') };
const Recogniser = () => window.SpeechRecognition || window.webkitSpeechRecognition;

/* ---------- rendering ---------- */
const MOUTHS = { positive: 'M8 14c1.8 2.8 6.2 2.8 8 0', neutral: 'M8.5 15.2h7', negative: 'M8 16.4c1.8-2.8 6.2-2.8 8 0' };
function paintMood() {
  const english = prefs.a === 'en' || prefs.b === 'en';
  for (const side of ['a', 'b']) {
    const row = panels[side].querySelector('.mood'), face = row.querySelector('svg');
    row.hidden = !prefs.mood;
    const m = moodOf(prefs[side], english);
    row.querySelector('span').textContent = m.label;
    face.toggleAttribute('hidden', !m.key);
    if (m.key) face.querySelector('.mouth').setAttribute('d', MOUTHS[m.key]);
  }
}
function paint() {
  paintMood();
  for (const side of ['a', 'b']) {
    const p = panels[side], on = want === side;
    p.querySelector('.mic').setAttribute('aria-pressed', on);
    // Only claim to be listening once the browser has really opened the mic.
    p.classList.toggle('hearing', on && listening());
    p.classList.toggle('waiting', on && !listening());
    p.querySelector('.label').textContent = !on ? `Speak ${lang(side).name}` : listening() ? 'Stop' : 'Wait…';
    p.querySelector('select').value = prefs[side];
  }
  $('status').textContent = notice ||
    (!want ? '' : listening() ? `Listening for ${lang(want).name}`
      : waiting.size && !prefs.headphones ? `${current ? 'Speaking' : 'Translating'}. You can talk after this.`
      : 'Starting the microphone…');
  $('clear').hidden = !$('log').children.length;
  $('empty').hidden = !!$('log').children.length || !$('live').hidden;
}
const listening = () => !!rec && rec.live && !rec.stopping && !hold && rec.side === want;
const toBottom = () => { $('scroll').scrollTop = $('scroll').scrollHeight; };

let previewId = 0, previewBusy = false;
function showLive(text, side) {
  const el = $('live');
  el.hidden = !text;
  const [src, out] = el.children;
  src.textContent = text;
  if (!text) { previewId++; out.textContent = ''; }
  else {
    src.lang = lang(side).speech;
    el.className = `entry live to-${other(side)}`;
    // Live previews only run on-device; online they would burn the quota.
    if (!previewBusy && onDevice(lang(side), lang(other(side)))) {
      previewBusy = true;
      const id = ++previewId;
      preview(text, lang(side), lang(other(side)))
        .then(t => { if (id === previewId) out.textContent = t; }, () => {})
        .finally(() => { previewBusy = false; });
    }
    toBottom();
  }
  paint();
}

/* ---------- sentence -> translation -> voice ---------- */
let voiceQueue = Promise.resolve();
let seq = 0, skipTo = 0;     // entries up to skipTo are no longer spoken
const waiting = new Set();   // entries still to be spoken
function commit(text, side, from, to) {
  text = text.trim();
  if (!text) return;
  const li = document.createElement('li');
  // By language, not side: a sentence can finish just after a swap.
  li.className = `entry to-${to.code === prefs.a ? 'a' : to.code === prefs.b ? 'b' : other(side)}`;
  const src = Object.assign(document.createElement('p'), { className: 'src', textContent: text, dir: 'auto', lang: from.speech });
  const out = Object.assign(document.createElement('p'), { className: 'out', textContent: '…', dir: 'auto', lang: to.speech });
  const btn = Object.assign(document.createElement('button'), { type: 'button', hidden: true });
  const err = Object.assign(document.createElement('p'), { className: 'err', hidden: true });
  li.append(src, out, err, btn);
  $('log').append(li);
  const entry = { li, btn, err, to, text: '', ready: null };

  const setEnglish = trackMood(from.code);
  if (from.code === 'en') setEnglish(text);
  const run = () => {
    err.hidden = true; btn.hidden = true; out.textContent = '…';
    entry.ready = translate(text, from, to).then(t => {
      entry.text = t; out.textContent = t;
      if (to.code === 'en') setEnglish(t);
      btn.textContent = 'Play again'; btn.hidden = false;
    }, e => {
      out.textContent = ''; err.textContent = e.message; err.hidden = false;
      btn.textContent = 'Try again'; btn.hidden = false;
    }).then(toBottom);
    enqueue(entry, false);
  };
  btn.onclick = () => {
    if (li.classList.contains('speaking')) return stopVoice();
    unlockVoice();
    entry.text ? enqueue(entry, true) : run();
  };
  run();
  paint();
  toBottom();
}

// Sentences translate in parallel but are always spoken in order.
function enqueue(entry, forced) {
  const id = ++seq;
  const wanted = () => id > skipTo && entry.text && (forced || prefs.aloud);
  if (forced || prefs.aloud) waiting.add(id);
  voiceQueue = voiceQueue.then(async () => {
    await entry.ready;
    if (wanted() && !prefs.headphones) await pauseMic();
    if (wanted()) await speak(entry);
  }).catch(console.error).finally(() => {
    waiting.delete(id);
    if (!waiting.size) { hold = false; syncMic(); }
    paint();
  });
}
// The person wants to talk now: drop everything still waiting to be spoken.
function skipVoice() {
  skipTo = seq;
  waiting.clear();
  hold = false;
  stopVoice();
}

/* ---------- voice ---------- */
const synth = window.speechSynthesis;
const norm = l => l.replace('_', '-').toLowerCase();
function voicesFor(l) {
  const base = norm(l.speech).split('-')[0];
  return (synth?.getVoices() || [])
    .filter(v => { const b = norm(v.lang).split('-')[0]; return b === base || (base === 'nb' && b === 'no'); })
    .sort((x, y) => (voiceRank(y) > 0) - (voiceRank(x) > 0) ||
      (norm(y.lang) === norm(l.speech)) - (norm(x.lang) === norm(l.speech)) || voiceRank(y) - voiceRank(x) || y.default - x.default);
}
// Apple lists robotic and joke voices first; rank natural ones above them.
function voiceRank(v) {
  if (/natural|premium|enhanced|siri/i.test(v.name)) return 3;
  if (/^(google|samantha|саманта|σαμάνθα|サマンサ|사만다|סמנתה|سامانثا)/i.test(v.name)) return 2;
  if (/eloquence|speech\.synthesis\.voice\./i.test(v.voiceURI) ||
    /^(eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley|albert|bad news|bahh|bells|boing|bubbles|cellos|fred|good news|jester|junior|kathy|organ|ralph|superstar|trinoids|whisper|wobble|zarvox)\b/i.test(v.name)) return 0;
  // Apple translates voice names, so joke voices can't all be matched by name.
  // They are all en-US: on Apple, skip en-US voices we don't recognise.
  if (norm(v.lang) === 'en-us' && /Mac|iPhone|iPad/.test(navigator.userAgent) && /[^\x00-\x7f]/.test(v.name)) return 0;
  return 1;
}
let current = null; // also keeps the utterance from being garbage collected
function speak(entry) {
  return new Promise(resolve => {
    const voices = voicesFor(entry.to);
    if (!synth || (synth.getVoices().length && !voices.length)) {
      entry.err.textContent = `This device has no ${entry.to.name} voice installed.`;
      entry.err.hidden = false;
      return resolve();
    }
    const u = new SpeechSynthesisUtterance(entry.text);
    u.lang = entry.to.speech;
    u.rate = prefs.rate;
    const v = voices.find(v => v.voiceURI === prefs.voices[entry.to.code]) || voices[0];
    if (v) { u.voice = v; u.lang = v.lang; }
    let over = false;
    const done = () => {
      if (over) return;
      over = true; clearTimeout(guard); current = null;
      entry.li.classList.remove('speaking'); entry.btn.textContent = 'Play again';
      paint();
      resolve();
    };
    // Some browsers never fire "end"; don't let that block the mic forever.
    const guard = setTimeout(() => { synth.cancel(); done(); }, 5000 + entry.text.length * 220 / prefs.rate);
    u.onend = done; u.onerror = done;
    current = { u, done };
    entry.li.classList.add('speaking'); entry.btn.textContent = 'Stop voice';
    synth.speak(u);
    paint();
  });
}
function stopVoice() { if (current) { const c = current; synth.cancel(); c.done(); } }
let unlocked = false;
function unlockVoice() { // iOS only allows speech after one utterance from a tap
  if (unlocked || !synth) return;
  unlocked = true;
  const u = new SpeechSynthesisUtterance(' '); u.volume = 0; synth.speak(u);
}

/* ---------- microphone ---------- */
const ERRORS = {
  'not-allowed': 'Microphone access is blocked. Allow it in your browser’s site settings.',
  'service-not-allowed': 'Speech recognition is turned off on this device.',
  'audio-capture': 'No microphone was found.',
  'network': 'Speech recognition couldn’t connect. Check your connection or try Chrome or Safari.',
  'language-not-supported': 'This browser can’t recognise that language.',
};
let ended = [];
function syncMic() {
  if (rec) { if (rec.side !== want || hold) rec.stop(); return; }
  // Don't open the mic just to close it again for a translation that's coming.
  if (!want || hold || (waiting.size && !prefs.headphones)) return;
  const side = want, r = new (Recogniser())();
  // Fixed at start, so changing language mid-sentence can't mislabel it.
  const from = lang(side), to = lang(other(side));
  const began = Date.now();
  let used = 0, interim = '', over = false;
  const me = {
    side, live: false, stopping: false,
    stop() {
      if (me.stopping) return;
      me.stopping = true;
      try { r.stop(); } catch { /* already stopped */ }
      // Some browsers never confirm a stop, which would block the next mic.
      setTimeout(() => { if (!over) try { r.abort(); } catch { /* finish below */ } }, 2000);
      setTimeout(me.finish, 2500);
      paint();
    },
    finish() {
      if (over) return;
      over = true;
      if (interim) commit(interim, side, from, to); // some browsers end without a final result
      rec = null;
      showLive('', side);
      ended.splice(0).forEach(f => f());
      if (!want) releaseWake();
      retry = !me.stopping && Date.now() - began < 1000 ? retry + 1 : 0;
      if (retry > 6) { want = null; notice = 'Listening keeps stopping. Tap to try again.'; }
      setTimeout(syncMic, 300 * retry);
      paint();
    },
  };
  r.lang = from.speech;
  r.interimResults = true;
  // Android repeats results in continuous mode, so restart per phrase there.
  r.continuous = !/Android/i.test(navigator.userAgent);
  r.onstart = () => { me.live = granted = true; paint(); };
  r.onresult = e => {
    if (over) return;
    me.live = true;
    interim = '';
    for (let i = used; i < e.results.length; i++) {
      const res = e.results[i];
      if (res.isFinal) { commit(res[0].transcript, side, from, to); used = i + 1; }
      else interim += res[0].transcript;
    }
    retry = 0;
    showLive(interim, side);
  };
  // A late error from the previous mic must not switch off the new one.
  r.onerror = e => { if (!over && want === side && ERRORS[e.error]) { want = null; notice = ERRORS[e.error]; } };
  r.onend = me.finish;
  rec = me;
  try { r.start(); } catch { setTimeout(me.finish); }
  // Once permission is given, a mic that doesn't open is stuck: start over.
  if (granted) setTimeout(() => { if (!over && !me.live) { try { r.abort(); } catch { /* finish below */ } me.finish(); } }, 5000);
  paint();
}
function pauseMic() {
  hold = true;
  paint();
  if (!rec) return;
  return new Promise(resolve => { ended.push(resolve); syncMic(); });
}
function toggle(side) {
  notice = ''; retry = 0;
  if (want === side) want = null;
  else {
    if (!Recogniser()) { notice = 'This browser can’t listen. Open the app in Chrome or Safari.'; return paint(); }
    want = side;
    unlockVoice();
    if (current) skipVoice();
    warmDevice(lang(side), lang(other(side)));
    keepAwake();
  }
  syncMic();
  paint();
}
async function keepAwake() {
  try {
    const w = await navigator.wakeLock?.request('screen');
    if (want) { wake?.release(); wake = w; } else w?.release();
  } catch { /* optional */ }
}
function releaseWake() { wake?.release(); wake = null; }

/* ---------- controls ---------- */
for (const side of ['a', 'b']) {
  const sel = panels[side].querySelector('select');
  sel.append(...LANGS.map(l => new Option(l.name, l.code)));
  sel.onchange = () => {
    const old = prefs[side];
    want = null; notice = ''; syncMic();
    if (sel.value === prefs[other(side)]) prefs[other(side)] = old; // swap
    prefs[side] = sel.value;
    save(); paint();
  };
  panels[side].querySelector('.mic').onclick = () => toggle(side);
}
$('swap').onclick = () => {
  want = null; notice = ''; syncMic();
  [prefs.a, prefs.b] = [prefs.b, prefs.a];
  // Keep each language's colour consistent in the sentences already shown.
  for (const li of $('log').children) { li.classList.toggle('to-a'); li.classList.toggle('to-b'); }
  save(); paint();
};
$('clear').onclick = () => { stopVoice(); $('log').replaceChildren(); clearMood(); paint(); };

function fillSettings() {
  $('aloud').checked = prefs.aloud; $('headphones').checked = prefs.headphones;
  $('mood').checked = prefs.mood;
  $('rate').value = prefs.rate; $('rateOut').textContent = `${prefs.rate}×`;
  for (const [side, id] of [['a', 'voiceA'], ['b', 'voiceB']]) {
    const l = lang(side), voices = voicesFor(l);
    $(id + 'Label').textContent = `${l.name} voice`;
    $(id).replaceChildren(...(voices.length ? voices.map(v => new Option(`${v.name} (${v.lang})`, v.voiceURI)) : [new Option('No voice installed', '')]));
    $(id).disabled = !voices.length;
    $(id).value = voices.find(v => v.voiceURI === prefs.voices[l.code])?.voiceURI ?? voices[0]?.voiceURI ?? '';
    $(id).onchange = () => { prefs.voices[l.code] = $(id).value; save(); };
  }
  const both = onDevice(lang('a'), lang('b')) || onDevice(lang('b'), lang('a'));
  $('engineNote').textContent = (both ? 'Sentences are translated on this device where possible, otherwise by the MyMemory service.' : 'Sentences are sent to the MyMemory service to be translated.') +
    (prefs.mood ? ' Mood is worked out on this device, using a model by CardiffNLP (CC BY 4.0) downloaded from Hugging Face.' : '') +
    ' Your browser may send audio to its maker to recognise speech. The app itself doesn’t save what you say.';
}
$('openSettings').onclick = () => { fillSettings(); $('settings').showModal(); };
synth?.addEventListener?.('voiceschanged', () => { if ($('settings').open) fillSettings(); });
$('aloud').onchange = e => { prefs.aloud = e.target.checked; if (!prefs.aloud) stopVoice(); save(); };
$('headphones').onchange = e => { prefs.headphones = e.target.checked; save(); };

// A phone with too little memory can crash while loading the model. The marker
// survives a crash but not a normal close, so the next start can turn mood off.
const LOADING = 'outloud-mood-loading';
const mark = on => { try { on ? localStorage.setItem(LOADING, '1') : localStorage.removeItem(LOADING); } catch { /* private mode */ } };
function setMood(on) {
  prefs.mood = on; save();
  if (on) {
    mark(true);
    startMood(state => {
      if (state !== 'loading') mark(false);
      if (state === 'error') { prefs.mood = false; save(); notice = 'The mood model couldn’t load. You can turn it on again in Settings.'; }
      state === 'error' ? paint() : paintMood();
    });
  } else { mark(false); stopMood(); }
  paint();
}
$('mood').onchange = e => { notice = ''; setMood(e.target.checked); fillSettings(); };
addEventListener('pagehide', () => mark(false));
$('rate').oninput = e => { prefs.rate = +e.target.value; $('rateOut').textContent = `${prefs.rate}×`; save(); };

document.addEventListener('visibilitychange', () => { if (document.hidden && want) { want = null; syncMic(); paint(); } });

/* ---------- install and offline shell ---------- */
let installer = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installer = e; $('install').hidden = false; });
$('install').onclick = () => { installer?.prompt(); installer = null; $('install').hidden = true; };
addEventListener('appinstalled', () => { $('install').hidden = true; });
navigator.serviceWorker?.register('sw.js').catch(console.error);

if (!Recogniser()) $('emptyHint').textContent = 'This browser can’t listen. Open the app in Chrome or Safari.';
let crashed = false;
try { crashed = !!localStorage.getItem(LOADING); } catch { /* private mode */ }
if (prefs.mood && crashed) { setMood(false); notice = 'Mood was turned off because it didn’t finish loading last time.'; }
else if (prefs.mood) setMood(true);
paint();
