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
const reviewChart = new LineChart($('review'), [{ key: 'pct', label: 'Level', color: '#338ced' }], { fmtX: mmss });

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
  csvRows.push([s.index, session.phase, s.red, s.ir, s.flags, p.valid ? 1 : 0, p.hbo?.toFixed(3) ?? '', p.hbr?.toFixed(3) ?? '', session.level.toFixed(3)].join());
  session.push(p);
  lake.level = session.phase === 'rest' ? 0.3 : session.level;
  if (session.phase === 'done') finish();
}

function start() {
  session = new Session(Number($('minutes').value) * 60);
  csvRows = []; $('summary').hidden = true;
  navigator.wakeLock?.request('screen').then(l => { if (session) wakeLock = l; else l.release(); }).catch(() => {});
  refresh();
}

function finish() {
  const done = session, r = done.summary(), demo = last !== null && !$('badge').hidden;
  session = null; lake.level = 0; $('phase').textContent = '';
  wakeLock?.release(); wakeLock = null;
  const when = new Date().toISOString();
  csvName = `focus-${demo ? 'demo-' : ''}${when.slice(0, 19).replace(/:/g, '-')}.csv`;
  $('hint').textContent = r.seconds ? (demo ? 'Done. Demo sessions are not saved.' : 'Done.') : 'Stopped before training began.';
  if (r.seconds) {
    $('summary').hidden = false;
    $('stats').innerHTML = [['Score', r.score], ['Above baseline', `${r.abovePct}%`], ['Trained', mmss(r.seconds)], ['Paused', mmss(r.pausedSeconds)]]
      .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
    reviewChart.set(done.rows.map(x => ({ t: x.t, pct: x.level * 100 })));
    if (!demo) { store.save({ when, ...r }); renderHistory(); }
  }
  refresh();
}

function renderHistory() {
  const list = store.load().reverse();
  $('history').innerHTML = list.map(s => `<tr><td>${new Date(s.when).toLocaleString()}<td>${mmss(s.seconds)}<td>${s.score}<td>${s.abovePct}%<td>${mmss(s.pausedSeconds)}`).join('')
    || '<tr><td colspan="5">No sessions yet';
  $('clear').hidden = !list.length;
}

function refresh() {
  const stale = !source || performance.now() - lastDataAt > 2000;
  const ready = source && sensorOk;
  $('calibrate').disabled = !ready || !!session;
  $('minutes').disabled = !!session;
  $('start').disabled = !session && !(ready && calibrated && last?.valid && !stale);
  $('start').textContent = session ? 'Stop' : 'Start session';
  $('quality').textContent = !last || stale ? '–' : last.valid ? 'Good' : last.reason;
  const bpm = last?.valid && !stale ? proc.pulse() : null;
  $('pulse').textContent = bpm ? `${Math.round(bpm)} bpm` : '–';
  lake.paused = !!session && (stale || !last?.valid);
  if (session) {
    $('phase').textContent = session.phase === 'rest' ? `Rest ${mmss(session.remaining)}` : `Focus ${mmss(session.remaining)}`;
    $('hint').textContent = lake.paused ? `Paused: ${stale ? 'no data' : last.reason}` : session.phase === 'rest' ? 'Relax and look at the lake.' : 'Gather the fireflies.';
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
$('csv').onclick = () => store.download(csvName, 'index,phase,red,ir,flags,valid,hbo,hbr,level\n' + csvRows.join('\n'));
$('clear').onclick = () => { if (confirm('Delete all saved sessions from this browser?')) { store.clear(); renderHistory(); } };
renderHistory(); refresh(); setInterval(refresh, 250);
