import { translate, warmDevice, onDevice, preview } from './translate.js';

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
const nav = navigator.language.toLowerCase().split('-')[0];
const mine = LANGS.find(l => l.code.split('-')[0] === nav)?.code || 'en';
const prefs = { a: mine, b: mine === 'en' ? 'es' : 'en', aloud: true, headphones: false, rate: 1, voices: {} };
try { Object.assign(prefs, JSON.parse(localStorage.getItem('outloud') || '{}')); } catch { /* defaults */ }
if (!byCode(prefs.a) || !byCode(prefs.b) || prefs.a === prefs.b) { prefs.a = 'en'; prefs.b = 'es'; }
const save = () => { try { localStorage.setItem('outloud', JSON.stringify(prefs)); } catch { /* private mode */ } };
const lang = side => byCode(prefs[side]);

/* ---------- state ---------- */
let want = null;       // side the user wants to listen to
let rec = null;        // running recogniser
let recSide = null;
let hold = false;      // mic paused while the app is speaking
let retry = 0;
let notice = '';
let wake = null;
const panels = { a: document.querySelector('.side.a'), b: document.querySelector('.side.b') };
const Recogniser = () => window.SpeechRecognition || window.webkitSpeechRecognition;

/* ---------- rendering ---------- */
function paint() {
  for (const side of ['a', 'b']) {
    const p = panels[side], on = want === side;
    p.querySelector('.mic').setAttribute('aria-pressed', on);
    p.classList.toggle('hearing', on && recSide === side && !hold);
    p.querySelector('.label').textContent = on ? 'Stop' : `Speak ${lang(side).name}`;
    p.querySelector('select').value = prefs[side];
  }
  $('status').textContent = notice ||
    (want ? (hold ? 'Speaking. The mic resumes after this.' : `Listening for ${lang(want).name}`) : '');
  $('clear').hidden = !$('log').children.length;
  $('empty').hidden = !!$('log').children.length || !$('live').hidden;
}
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
let pending = 0;
function commit(text, side, from, to) {
  text = text.trim();
  if (!text) return;
  const li = document.createElement('li');
  li.className = `entry to-${other(side)}`;
  const src = Object.assign(document.createElement('p'), { className: 'src', textContent: text, dir: 'auto', lang: from.speech });
  const out = Object.assign(document.createElement('p'), { className: 'out', textContent: '…', dir: 'auto', lang: to.speech });
  const btn = Object.assign(document.createElement('button'), { type: 'button', hidden: true });
  const err = Object.assign(document.createElement('p'), { className: 'err', hidden: true });
  li.append(src, out, err, btn);
  $('log').append(li);
  const entry = { li, btn, err, to, text: '', ready: null };

  const run = () => {
    err.hidden = true; btn.hidden = true; out.textContent = '…';
    entry.ready = translate(text, from, to).then(t => {
      entry.text = t; out.textContent = t;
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
  pending++;
  voiceQueue = voiceQueue.then(async () => {
    await entry.ready;
    if (entry.text && (forced || prefs.aloud)) {
      if (!prefs.headphones) await pauseMic();
      await speak(entry);
    }
  }).catch(console.error).finally(() => {
    if (--pending === 0) { hold = false; syncMic(); paint(); }
  });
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
      resolve();
    };
    // Some browsers never fire "end"; don't let that block the mic forever.
    const guard = setTimeout(() => { synth.cancel(); done(); }, 5000 + entry.text.length * 220 / prefs.rate);
    u.onend = done; u.onerror = done;
    current = { u, done };
    entry.li.classList.add('speaking'); entry.btn.textContent = 'Stop voice';
    synth.speak(u);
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
  if (rec) { if (recSide !== want || hold) try { rec.stop(); } catch { /* already stopping */ } return; }
  if (!want || hold) return;
  const side = want, r = new (Recogniser())();
  // Fixed at start, so changing language mid-sentence can't mislabel it.
  const from = lang(side), to = lang(other(side));
  const began = Date.now();
  let used = 0, interim = '';
  r.lang = from.speech;
  r.interimResults = true;
  // Android repeats results in continuous mode, so restart per phrase there.
  r.continuous = !/Android/i.test(navigator.userAgent);
  r.onresult = e => {
    interim = '';
    for (let i = used; i < e.results.length; i++) {
      const res = e.results[i];
      if (res.isFinal) { commit(res[0].transcript, side, from, to); used = i + 1; }
      else interim += res[0].transcript;
    }
    retry = 0;
    showLive(interim, side);
  };
  r.onerror = e => { if (ERRORS[e.error]) { want = null; notice = ERRORS[e.error]; } };
  r.onend = () => {
    if (interim) commit(interim, side, from, to); // some browsers end without a final result
    rec = recSide = null;
    showLive('', side);
    ended.splice(0).forEach(f => f());
    if (!want) releaseWake();
    retry = Date.now() - began < 1000 ? retry + 1 : 0;
    if (retry > 6) { want = null; notice = 'Listening keeps stopping. Tap to try again.'; }
    setTimeout(syncMic, retry ? 300 * retry : 0);
    paint();
  };
  rec = r; recSide = side;
  try { r.start(); } catch { rec = recSide = null; want = null; notice = 'Couldn’t start the microphone. Tap to try again.'; }
  paint();
}
function pauseMic() {
  hold = true;
  paint();
  if (!rec) return;
  return new Promise(resolve => { ended.push(resolve); setTimeout(resolve, 1500); syncMic(); });
}
function toggle(side) {
  notice = ''; retry = 0;
  if (want === side) want = null;
  else {
    if (!Recogniser()) { notice = 'This browser can’t listen. Open the app in Chrome or Safari.'; return paint(); }
    want = side;
    unlockVoice();
    stopVoice();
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
$('clear').onclick = () => { stopVoice(); $('log').replaceChildren(); paint(); };

function fillSettings() {
  $('aloud').checked = prefs.aloud; $('headphones').checked = prefs.headphones;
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
    ' Your browser may send audio to its maker to recognise speech. The app itself doesn’t save what you say.';
}
$('openSettings').onclick = () => { fillSettings(); $('settings').showModal(); };
synth?.addEventListener?.('voiceschanged', () => { if ($('settings').open) fillSettings(); });
$('aloud').onchange = e => { prefs.aloud = e.target.checked; if (!prefs.aloud) stopVoice(); save(); };
$('headphones').onchange = e => { prefs.headphones = e.target.checked; save(); };
$('rate').oninput = e => { prefs.rate = +e.target.value; $('rateOut').textContent = `${prefs.rate}×`; save(); };

document.addEventListener('visibilitychange', () => { if (document.hidden && want) { want = null; syncMic(); paint(); } });

/* ---------- install and offline shell ---------- */
let installer = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installer = e; $('install').hidden = false; });
$('install').onclick = () => { installer?.prompt(); installer = null; $('install').hidden = true; };
addEventListener('appinstalled', () => { $('install').hidden = true; });
navigator.serviceWorker?.register('sw.js').catch(console.error);

if (!Recogniser()) $('emptyHint').textContent = 'This browser can’t listen. Open the app in Chrome or Safari.';
paint();
