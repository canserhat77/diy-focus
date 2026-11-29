import { CMD, FLAG, RATE } from './protocol.js';
import { BleSource, SimSource } from './sources.js';
import { Processor } from './dsp.js';
import { Session } from './session.js';
import { Lake } from './lake.js';
import { LineChart } from './chart.js';
import * as store from './store.js';

const $ = id => document.getElementById(id);
const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const proc = new Processor(), lake = new Lake($('lake'));
const liveChart = new LineChart($('live'), [{ key: 'hbo', label: 'HbO', color: '#338ced' }, { key: 'hbr', label: 'HbR', color: '#e76624' }], { fmtX: mmss });
const reviewChart = new LineChart($('review'), [{ key: 'ox', label: 'Diff', color: '#338ced' }], { fmtX: mmss });

let source = null, session = null, last = null, live = [], csvRows = [], csvName = '', calibrated = false, sensorOk = false, calSeen = false, lastDataAt = 0, wakeLock = null;

const showError = m => { $('error').textContent = m ?? ''; $('error').hidden = !m; };

async function connect(Source) {
  showError();
  if (Source === BleSource && !navigator.bluetooth) {
    return showError('This browser has no Web Bluetooth. Use Chrome, Edge or Chromium. On Linux, enable chrome://flags/#enable-experimental-web-platform-features and restart it. The page must be on localhost or https.');
  }
  $('connect').disabled = $('demo').disabled = true;
  const src = new Source({
    samples: list => { if (source === src) list.forEach(onSample); },
    status: s => {
      if (source !== src && source !== null) return;
      sensorOk = s.sensorOk;
      $('battWrap').hidden = !s.batteryMv;
      $('battery').textContent = `${(s.batteryMv / 1000).toFixed(2)} V`;
      showError(s.sensorOk ? '' : 'Device found, but its sensor is not answering. Check the sensor cable, then reconnect.');
    },
    disconnect: () => { if (source === src) onDisconnect(); },
  });
  proc.reset(); live = []; last = null; calibrated = false; calSeen = false;
  source = src;
  try {
    await src.connect();
    if (source !== src) throw new Error('The device disconnected.');
    $('badge').hidden = !src.demo;
    $('connect').hidden = $('demo').hidden = true; $('disconnect').hidden = false;
    $('state').textContent = 'Connected';
    $('hint').textContent = 'Put the headband on, sit still, and press Calibrate.';
  } catch (e) {
    source = null;
    if (e.name !== 'NotFoundError') showError(`Could not connect: ${e.message}`);
  }
  $('connect').disabled = $('demo').disabled = false;
  refresh();
}

function onDisconnect() {
  source = null;
  if (session) finish();
  last = null; sensorOk = false; calibrated = false;
  $('connect').hidden = $('demo').hidden = false; $('disconnect').hidden = true; $('badge').hidden = true;
  $('state').textContent = 'Not connected'; $('hint').textContent = 'Connect your device, or try the demo.';
  lake.level = 0;
  refresh();
}

function onSample(s) {
  lastDataAt = performance.now();
  const p = proc.push(s);
  last = p;
  if (s.flags & FLAG.calibrating) { calSeen = true; live = []; }
  else if (calSeen) { calSeen = false; calibrated = true; $('hint').textContent = 'Calibrated. When the contact reads Good, start a session.'; }
  if (p.valid && s.index % 3 === 0) {
    live.push({ t: s.index / RATE, hbo: p.hbo, hbr: p.hbr });
    while (live[0].t < s.index / RATE - 60) live.shift();
  }
  if (!session) return;
  csvRows.push([s.index, session.phase, session.block, s.red, s.ir, s.flags, p.valid ? 1 : 0, p.hbo?.toFixed(3) ?? '', p.hbr?.toFixed(3) ?? '', session.level.toFixed(3), session.mode === 'control' ? 'control' : 'focus'].join());
  session.push(p);
  lake.level = session.phase === 'focus' && session.mode === 'train' ? session.level : 0.3;
  if (session.phase === 'done') finish();
}

function start() {
  session = new Session(Number($('cycles').value), { mode: $('mode').value });
  csvRows = []; $('summary').hidden = true;
  navigator.wakeLock?.request('screen').then(l => { if (session) wakeLock = l; else l.release(); }).catch(() => {});
  refresh();
}

function finish() {
  const done = session, r = done.summary(), demo = last !== null && !$('badge').hidden;
  session = null; lake.level = 0; $('phase').textContent = '';
  wakeLock?.release(); wakeLock = null;
  const when = new Date().toISOString();
  csvName = `${done.mode === 'control' ? 'control' : 'focus'}-${demo ? 'demo-' : ''}${when.slice(0, 19).replace(/:/g, '-')}.csv`;
  const ended = done.phase === 'done';
  $('hint').textContent = r.seconds ? (demo ? 'Done. Demo sessions are not saved.' : 'Done.') : 'Stopped during warm-up.';
  if (r.seconds) {
    $('summary').hidden = false;
    $('stats').innerHTML = [['Result', verdictText(r)], ['Score (50 = same as rest)', r.score ?? '–'], ['Recorded', mmss(r.seconds)], ['Paused', mmss(r.pausedSeconds)]]
      .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
    $('why').textContent = (r.reason ? `Why: ${r.reason}. ` : '')
      + (r.effects.length ? `Focus minus rest, per block: ${r.effects.map(x => (x > 0 ? '+' : '') + x.toFixed(2)).join(', ')}. ` : '')
      + (r.drifting ? `Warning: strong drift (${(r.drift / r.noise).toFixed(0)}× the normal wobble). The test allows for it but is less sensitive; a snug band and longer wear before starting help. ` : '')
      + controlNote(r);
    reviewChart.set(done.rows);
    if (!demo) { store.save({ when, v: 2, ended, ...r }); renderHistory(); }
  }
  refresh();
}

const verdictText = r => r.verdict === 'unreliable' ? 'Unreliable' : r.mode === 'control'
  ? (r.verdict === 'no clear difference' ? 'No difference found (good)' : 'Difference WITHOUT focusing')
  : r.verdict[0].toUpperCase() + r.verdict.slice(1);

function controlNote(r) {
  if (r.verdict === 'unreliable') return 'No score is shown because it would not mean anything.';
  if (r.mode === 'control') return r.verdict === 'no clear difference'
    ? 'Sitting still showed no clear difference, as it should. One test is not proof: repeat it on other days.'
    : 'You were not trying to focus, yet the blocks differ. By chance this happens about 1 time in 20; if it repeats, focus scores cannot be trusted.';
  const c = store.load().filter(s => s.v === 2 && s.mode === 'control' && s.verdict !== 'unreliable').at(-1);
  return c ? `Your latest control: ${verdictText(c).toLowerCase()}.` : 'Run a control test to see what this scores when you are not trying.';
}

function renderHistory() {
  const list = store.load().reverse();
  $('history').innerHTML = list.map(s => `<tr><td>${new Date(s.when).toLocaleString()}<td>${s.v === 2 ? s.mode === 'control' ? 'Control' : 'Focus' : 'Old scoring'}<td>${mmss(s.seconds)}<td>${s.v === 2 ? verdictText(s) : 'Not comparable'}<td>${s.v === 2 ? s.score ?? '–' : '–'}<td>${mmss(s.pausedSeconds)}`).join('')
    || '<tr><td colspan="6">No sessions yet';
  $('clear').hidden = !list.length;
}

function refresh() {
  const stale = !source || performance.now() - lastDataAt > 2000;
  const ready = source && sensorOk;
  $('calibrate').disabled = !ready || !!session;
  $('cycles').disabled = $('mode').disabled = !!session;
  $('start').disabled = !session && !(ready && calibrated && last?.valid && !stale);
  $('start').textContent = session ? 'Stop' : 'Start session';
  $('quality').textContent = !last || stale ? '–' : last.valid ? 'Good' : last.reason;
  const bpm = last?.valid && !stale ? proc.pulse() : null;
  $('pulse').textContent = bpm ? `${Math.round(bpm)} bpm` : '–';
  lake.paused = !!session && (stale || !last?.valid);
  if (session) {
    const control = session.mode === 'control', ph = session.phase;
    const name = control && ph !== 'warmup' ? 'Control' : { warmup: 'Warm-up', rest: 'Rest', focus: 'Focus' }[ph];
    const left = control && ph !== 'warmup' ? session.totalRemaining : session.remaining;
    $('phase').textContent = `${name} ${mmss(left)}`;
    $('hint').textContent = lake.paused ? `Paused: ${stale ? 'no data' : last.reason}`
      : ph === 'warmup' ? 'Sit still while the sensor settles. Starts as soon as the signal is calm (2 to 5 min).'
      : control ? 'Just sit still. Do not try to focus.'
      : ph === 'rest' ? `Relax. Block ${session.block + 1} of ${session.total}` : `Gather the fireflies. Block ${session.block + 1} of ${session.total}`;
  }
  liveChart.set(live);
}

$('connect').onclick = () => connect(BleSource);
$('demo').onclick = () => connect(SimSource);
$('disconnect').onclick = () => source?.disconnect();
$('calibrate').onclick = async () => {
  calibrated = false; $('hint').textContent = 'Calibrating, keep still…';
  try { await source.send(CMD.calibrate); } catch (e) { showError(`Calibration failed: ${e.message}`); }
};
$('start').onclick = () => session ? finish() : start();
$('csv').onclick = () => store.download(csvName, 'index,phase,block,red,ir,flags,valid,hbo,hbr,level,mode\n' + csvRows.join('\n'));
$('clear').onclick = () => { if (confirm('Delete all saved sessions from this browser?')) { store.clear(); renderHistory(); } };
renderHistory(); refresh(); setInterval(refresh, 250);
