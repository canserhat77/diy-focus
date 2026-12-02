import { CMD, FLAG, RATE, rawRate, resetText, disconnectText } from './protocol.js';
import { BleSource, SimSource } from './sources.js';
import { Processor, Decimator, Beats, beatOk } from './dsp.js';
import { Session } from './session.js';
import { PracticeSession, BreathSession, pacer, SETTLE, BASELINE } from './practice.js';
import { Lake } from './lake.js';
import { LineChart } from './chart.js';
import * as store from './store.js';

const $ = id => document.getElementById(id);
const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const HB = [{ key: 'hbo', label: 'HbO', color: '#338ced' }, { key: 'hbr', label: 'HbR', color: '#e76624' }];
const HR = [{ key: 'bpm', label: 'Pulse', color: '#e0556a' }, { key: 'pace', label: 'Guide', color: '#7c8a9c', hideValue: true }];
const OX = [{ key: 'ox', label: 'Diff', color: '#338ced' }];
const CYCLES = { 3: 4, 5: 7, 10: 14 };  // minutes -> focus blocks in the block test
const MODE_NAME = { practice: 'Focus', breathing: 'Breathing', train: 'Focus test', control: 'Control' };
const CSV_MODE = { practice: 'practice', breathing: 'breathing', train: 'focus', control: 'control' };
const HR_DELAY = 1.5;  // s: the chart waits for the next beat so it can interpolate

const proc = new Processor(), lake = new Lake($('lake'));
const liveChart = new LineChart($('live'), HB, { fmtX: mmss });
const reviewChart = new LineChart($('review'), OX, { fmtX: mmss, gap: 3 });

let source = null, session = null, last = null, live = [], csvRows = [], csvName = '', calibrated = false, sensorOk = false, calSeen = false, lastDataAt = 0, wakeLock = null;
let userClosed = false, decim = null, beatDet = null, hrList = [], hrLive = [], newBeats = [];

const showError = m => { $('error').textContent = m ?? ''; $('error').hidden = !m; };

async function connect(Source) {
  showError();
  if (Source === BleSource && !navigator.bluetooth) {
    return showError('This browser has no Web Bluetooth. Use Chrome, Edge or Chromium. On Linux, enable chrome://flags/#enable-experimental-web-platform-features and restart it. The page must be on localhost or https.');
  }
  $('connect').disabled = $('demo').disabled = true;
  const src = new Source({
    samples: list => { if (source === src) list.forEach(onRaw); },
    status: s => {
      if (source !== src && source !== null) return;
      sensorOk = s.sensorOk;
      if (!decim || beatDet.rate !== rawRate(s.version)) {
        decim = new Decimator(rawRate(s.version) / RATE); beatDet = new Beats(rawRate(s.version));
      }
      $('battWrap').hidden = !s.batteryMv;
      $('battery').textContent = `${(s.batteryMv / 1000).toFixed(2)} V`;
      $('diag').hidden = s.uptime === undefined;
      if (s.uptime !== undefined) {
        $('diag').textContent = `Device on for ${mmss(s.uptime)} · started by: ${resetText(s.resetReason)} · last disconnect: ${disconnectText(s.lastDisconnect)}`
          + (s.sendFails ? ` · ${s.sendFails} packets not sent` : '');
      }
      showError(s.sensorOk ? '' : 'Device found, but its sensor is not answering. Check the sensor cable, then reconnect.');
    },
    disconnect: () => { if (source === src) onDisconnect(); },
  });
  proc.reset(); live = []; hrList = []; hrLive = []; last = null; calibrated = false; calSeen = false; decim = beatDet = null;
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
  const lost = !userClosed;
  source = null; userClosed = false;
  if (session) finish();
  last = null; sensorOk = false; calibrated = false;
  $('connect').hidden = $('demo').hidden = false; $('disconnect').hidden = true; $('badge').hidden = true;
  $('state').textContent = 'Not connected';
  $('hint').textContent = lost ? `Connection lost at ${new Date().toLocaleTimeString()}. Reconnect: the line under the buttons will say why.` : 'Connect your device, or try the demo.';
  lake.level = 0; lake.breath = null;
  refresh();
}

// Raw samples (25 or 100 Hz): beats are timed at the full rate, everything else runs at 25 Hz.
function onRaw(s) {
  if (!decim) return;
  const b = beatDet.push(s), d = decim.push(s);
  if (d) onSample(d);
  if (b) onBeat(b);
}

function onBeat(b) {
  const ok = !!last?.valid && beatOk(b, proc);  // the 25 Hz processor also checks for movement
  if (session?.mode === 'breathing') session.beat(b, ok);
  if (!ok) return;
  newBeats.push(b.t.toFixed(3));
  hrList.push({ t: b.t - b.ibi / 2, bpm: 60 / b.ibi });
  while (hrList[0].t < b.t - 90) hrList.shift();
}

function hrAt(t) {
  const i = hrList.findIndex(x => x.t > t);
  if (i < 1 || hrList[i].t - hrList[i - 1].t > 3) return null;
  const a = hrList[i - 1], b = hrList[i];
  return a.bpm + (b.bpm - a.bpm) * (t - a.t) / (b.t - a.t);
}

function onSample(s) {
  lastDataAt = performance.now();
  const p = proc.push(s);
  last = p;
  if (s.flags & FLAG.calibrating) { calSeen = true; live = []; }
  else if (calSeen) { calSeen = false; calibrated = true; $('hint').textContent = 'Calibrated. When the contact reads Good, start a session.'; }
  const now = s.index / RATE;
  if (p.valid && s.index % 3 === 0) {
    live.push({ t: now, hbo: p.hbo, hbr: p.hbr });
    while (live[0].t < now - 60) live.shift();
  }
  if (s.index % 6 === 0) hrRow(now - HR_DELAY);
  if (!session) { newBeats = []; return; }
  const breath = session.mode === 'breathing' ? session.breath : null;
  csvRows.push([s.index, session.phase, session.block, Math.round(s.red), Math.round(s.ir), s.flags, p.valid ? 1 : 0, p.hbo?.toFixed(3) ?? '', p.hbr?.toFixed(3) ?? '',
    session.level.toFixed(3), CSV_MODE[session.mode], breath?.toFixed(3) ?? '', newBeats.join(' ')].join());
  newBeats = [];
  session.push(p, s.index);
  lake.level = session.mode === 'breathing' ? (session.phase === 'breathe' ? session.level : 0.3)
    : session.phase === 'focus' && session.mode !== 'control' ? session.level : 0.3;
  if (session.phase === 'done') finish();
}

// Live heart-rate chart, 4 rows/s. The guide is drawn scaled into the heart-rate range.
function hrRow(t) {
  const bpm = hrAt(t);
  let pace = null;
  if (session?.mode === 'breathing' && session.t0 !== null && t - session.t0 >= BASELINE) {
    const v = hrLive.map(r => r.bpm).filter(Number.isFinite), lo = Math.min(...v), hi = Math.max(...v);
    const mid = v.length ? (lo + hi) / 2 : 65, half = Math.max(3, v.length ? (hi - lo) / 2 : 3);
    pace = mid - half + 2 * half * pacer(t - session.t0 - BASELINE, session.period);
  }
  if (bpm === null && pace === null) return;
  hrLive.push({ t, bpm, pace });
  while (hrLive[0].t < t - 60) hrLive.shift();
}

function start() {
  const mode = $('mode').value, min = Number($('length').value);
  session = mode === 'practice' ? new PracticeSession(min * 60)
    : mode === 'breathing' ? new BreathSession(min * 60, Number($('pace').value))
    : new Session(CYCLES[min], { mode });
  csvRows = []; newBeats = []; $('summary').hidden = true;
  if (mode === 'breathing') {
    const s = session, t = () => s.paced + Math.min(0.5, (performance.now() - lastDataAt) / 1000);
    lake.breath = () => s.phase === 'breathe' ? pacer(t(), s.period) : null;
  }
  navigator.wakeLock?.request('screen').then(l => { if (session) wakeLock = l; else l.release(); }).catch(() => {});
  refresh();
}

function finish() {
  const done = session, r = done.summary(), demo = last !== null && !$('badge').hidden;
  session = null; lake.level = 0; lake.breath = null; $('phase').textContent = '';
  wakeLock?.release(); wakeLock = null;
  const when = new Date().toISOString();
  csvName = `${CSV_MODE[done.mode]}-${demo ? 'demo-' : ''}${when.slice(0, 19).replace(/:/g, '-')}.csv`;
  const ended = done.phase === 'done';
  $('hint').textContent = r.seconds ? (demo ? 'Done. Demo sessions are not saved.' : 'Done.') : 'Stopped before it started.';
  if (r.seconds) {
    $('summary').hidden = false;
    const [stats, why, chart] = done.mode === 'breathing' ? breathingResult(r, done)
      : done.mode === 'practice' ? practiceResult(r, done) : blockResult(r, done);
    $('stats').innerHTML = stats.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
    $('why').textContent = why;
    $('reviewLabel').textContent = chart.label;
    reviewChart.series = chart.series; reviewChart.set(chart.rows);
    if (!demo) { store.save({ when, v: done.mode === 'breathing' || done.mode === 'practice' ? 3 : 2, ended, ...r }); renderHistory(); }
  }
  refresh();
}

function breathingResult(r, s) {
  const f = x => x === null ? '–' : `${x.toFixed(1)} bpm`;
  const rows = s.rows.map(x => ({ t: x.t, bpm: x.bpm }));
  return [[['Heart swing', f(r.swing)], ['Normal breathing', f(r.baseSwing)], ['Follows breath', r.follow === null ? '–' : `${Math.round(100 * r.follow)}%`],
    ['Pulse', r.bpm === null ? '–' : `${Math.round(r.bpm)} bpm`], ['Paced', mmss(r.seconds)]],
  `Heart swing: how much your heart rate rose and fell with each guided breath (peak to trough). Normal breathing: the same rhythm measured in the first minute, before guiding. Follows breath: how much of your heart-rate change moved with the guide. `
    + (!r.done ? 'Stopped early. ' : '')
    + (r.coverage < 0.8 ? `Only ${Math.round(100 * r.coverage)}% of heartbeats were usable (movement or poor contact), so treat these numbers with care. ` : '')
    + 'Larger swing with slow breathing is normal and healthy; it is not a measure of focus.',
  { label: 'Pulse from each heartbeat, bpm', series: [HR[0]], rows }];
}

function practiceResult(r, s) {
  return [[['Fireflies gathered', `${r.gathered}%`], ['Focus time', mmss(r.seconds)], ['Paused', mmss(r.pausedSeconds)]],
    (!r.done ? 'Stopped early. ' : '') + 'Gathered: share of the time the fireflies were mostly in their ring. It is a game score from forehead skin blood flow; your control and focus tests showed this signal does not follow focus, so the session is practice with company, not a measurement.',
    { label: 'Difference HbO − HbR during focus, relative units', series: OX, rows: s.rows }];
}

function blockResult(r, s) {
  return [[['Result', verdictText(r)], ['Score (50 = same as rest)', r.score ?? '–'], ['Recorded', mmss(r.seconds)], ['Paused', mmss(r.pausedSeconds)]],
    (r.reason ? `Why: ${r.reason}. ` : '')
      + (r.effects.length ? `Focus minus rest, per block: ${r.effects.map(x => (x > 0 ? '+' : '') + x.toFixed(2)).join(', ')}. ` : '')
      + (r.drifting ? `Warning: strong drift (${(r.drift / r.noise).toFixed(0)}× the normal wobble). The test allows for it but is less sensitive; a snug band and longer wear before starting help. ` : '')
      + controlNote(r),
    { label: 'Difference HbO − HbR over the session, relative units', series: OX, rows: s.rows }];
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

function historyRow(s) {
  if (s.v === 3 && s.mode === 'breathing') {
    const f = x => x == null ? '–' : x.toFixed(1);
    return ['Breathing', `Swing ${f(s.swing)} bpm (normal ${f(s.baseSwing)})`, s.follow == null ? '–' : `${Math.round(100 * s.follow)}% follow`, '–'];
  }
  if (s.v === 3) return ['Focus', 'Practice', `${s.gathered}% gathered`, mmss(s.pausedSeconds)];
  if (s.v === 2) return [s.mode === 'control' ? 'Control' : 'Focus test', verdictText(s), s.score ?? '–', mmss(s.pausedSeconds)];
  return ['Old scoring', 'Not comparable', '–', mmss(s.pausedSeconds)];
}

function renderHistory() {
  const list = store.load().reverse();
  $('history').innerHTML = list.map(s => {
    const [mode, result, score, paused] = historyRow(s);
    return `<tr><td>${new Date(s.when).toLocaleString()}<td>${mode}<td>${mmss(s.seconds)}<td>${result}<td>${score}<td>${paused}`;
  }).join('') || '<tr><td colspan="6">No sessions yet';
  $('clear').hidden = !list.length;
}

function phaseText() {
  const s = session, ph = s.phase;
  if (s.mode === 'breathing') {
    if (ph === 'baseline') return [`Breathe normally ${mmss(s.remaining)}`, 'Just breathe as usual for a minute, so there is something to compare with.'];
    const u = ((s.paced / s.period) % 1 + 1) % 1, inhale = 0.4, left = u < inhale ? (inhale - u) * s.period : (1 - u) * s.period;
    return [`${u < inhale ? 'Breathe in' : 'Breathe out'} ${Math.ceil(left)}`,
      `In through the nose as the ring grows, slowly out as it shrinks. ${mmss(s.remaining)} left. Gentle breaths, not deep ones.`];
  }
  if (s.mode === 'practice') {
    return ph === 'settle' ? [`Settle ${mmss(s.remaining)}`, 'Sit still and relax while the baseline is measured.']
      : [`Focus ${mmss(s.remaining)}`, 'Gather the fireflies. Count down from 700 in 7s, or pick your own focus task.'];
  }
  const control = s.mode === 'control';
  const name = control && ph !== 'warmup' ? 'Control' : { warmup: 'Warm-up', rest: 'Rest', focus: 'Focus' }[ph];
  const left = control && ph !== 'warmup' ? s.totalRemaining : s.remaining;
  return [`${name} ${mmss(left)}`, ph === 'warmup' ? 'Sit still while the sensor settles. Starts as soon as the signal is calm (2 to 5 min).'
    : control ? 'Just sit still. Do not try to focus.'
    : ph === 'rest' ? `Relax. Block ${s.block + 1} of ${s.total}` : `Gather the fireflies. Block ${s.block + 1} of ${s.total}`];
}

function refresh() {
  const stale = !source || performance.now() - lastDataAt > 2000;
  const ready = source && sensorOk, mode = $('mode').value, breathing = (session?.mode ?? mode) === 'breathing';
  $('calibrate').disabled = !ready || !!session;
  $('length').disabled = $('mode').disabled = $('pace').disabled = !!session;
  $('paceWrap').hidden = mode !== 'breathing';
  $('extra').textContent = { practice: `+ ${SETTLE / 60} min settle`, breathing: `+ ${BASELINE / 60} min normal breathing`, train: '+ 2–5 min warm-up', control: '+ 2–5 min warm-up' }[mode];
  $('start').disabled = !session && !(ready && calibrated && last?.valid && !stale);
  $('start').textContent = session ? 'Stop' : 'Start session';
  $('quality').textContent = !last || stale ? '–' : last.valid ? 'Good' : last.reason;
  const bpm = last?.valid && !stale ? proc.pulse() : null;
  $('pulse').textContent = bpm ? `${Math.round(bpm)} bpm` : '–';
  lake.paused = !!session && (stale || (!last?.valid && session.mode !== 'breathing'));
  if (session) {
    const [phase, hint] = phaseText();
    $('phase').textContent = phase;
    $('hint').textContent = lake.paused ? `Paused: ${stale ? 'no data' : last.reason}` : hint;
  }
  $('liveTitle').firstChild.textContent = breathing ? 'Heart rate, last 60 s ' : 'Signal, last 60 s ';
  $('liveUnit').textContent = breathing ? 'bpm, from each heartbeat; grey = breathing guide' : 'relative units';
  $('liveLegend').hidden = breathing;
  liveChart.series = breathing ? HR : HB; liveChart.gap = breathing ? 2 : 1;
  liveChart.set(breathing ? hrLive : live);
}

$('connect').onclick = () => connect(BleSource);
$('demo').onclick = () => connect(SimSource);
// Closing or reloading the page doesn't always end the Bluetooth link by itself.
addEventListener('pagehide', () => { userClosed = true; source?.disconnect(); });
$('disconnect').onclick = () => { userClosed = true; source?.disconnect(); };
$('calibrate').onclick = async () => {
  calibrated = false; $('hint').textContent = 'Calibrating, keep still…';
  try { await source.send(CMD.calibrate); } catch (e) { showError(`Calibration failed: ${e.message}`); }
};
$('start').onclick = () => session ? finish() : start();
$('csv').onclick = () => store.download(csvName, 'index,phase,block,red,ir,flags,valid,hbo,hbr,level,mode,breath,beats\n' + csvRows.join('\n'));
$('clear').onclick = () => { if (confirm('Delete all saved sessions from this browser?')) { store.clear(); renderHistory(); } };
renderHistory(); refresh(); setInterval(refresh, 250);
