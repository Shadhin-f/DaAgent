// DaAgent self-update helper. Runs as a separate, detached process so it survives the app quitting:
// waits for the old app to exit, starts the new version, checks it is healthy, and if not, restores the
// previous commit and starts that instead. Writes the outcome to data/self-update.json for the app to report.
const fs = require('fs');
const { spawn, execFileSync } = require('child_process');

const P = JSON.parse(process.env.DAAGENT_UPDATE || '{}');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const log = (m) => { try { fs.appendFileSync(P.log, `${new Date().toISOString()} ${m}\n`); } catch { } };
const result = (patch) => { let r = {}; try { r = JSON.parse(fs.readFileSync(P.result, 'utf8')); } catch { } fs.writeFileSync(P.result, JSON.stringify({ ...r, ...patch, finishedAt: Date.now() })); };
const base = `http://127.0.0.1:${P.port}`;

async function up() { return fetch(base + '/healthz', { signal: AbortSignal.timeout(3000) }).then(r => r.text()).then(t => t === 'daagent-ok').catch(() => false); }
async function healthy() {
  for (let i = 0; i < 60; i++) { await sleep(1500); if (await up()) break; if (i === 59) return false; }
  const st = await fetch(base + '/api/state', { signal: AbortSignal.timeout(8000) }).then(r => r.json()).catch(() => null);
  if (!st || !st.status || !st.config) return false;
  for (const page of ['/', '/m']) { const r = await fetch(base + page).catch(() => null); if (!r || !r.ok) return false; }
  for (let i = 0; i < 3; i++) { await sleep(5000); if (!(await up())) return false; }   // and it stays up
  return true;
}
function start() {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.DAAGENT_UPDATE;
  const c = spawn(P.launch.cmd, P.launch.args, { cwd: P.root, env, detached: true, stdio: 'ignore', windowsHide: false });
  c.unref(); return c.pid;
}
function npmInstall() {
  try { execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund'], { cwd: P.root, stdio: 'ignore', timeout: 10 * 60_000, shell: process.platform === 'win32' }); log('npm install ok'); }
  catch (e) { log('npm install failed: ' + e.message); }
}
function stopPid(pid) { try { execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch { try { process.kill(pid); } catch { } } }

(async () => {
  log(`update ${P.prev?.slice(0, 7)} -> ${P.next?.slice(0, 7)}`);
  for (let i = 0; i < 40 && await up(); i++) await sleep(750);           // wait for the old app to quit
  if (await up()) { log('old app still running — stopping it'); try { execFileSync('taskkill', ['/pid', String(P.pid), '/F'], { stdio: 'ignore' }); } catch { } await sleep(2000); }
  if (P.npm) npmInstall();
  let pid = start(); log('started new version pid ' + pid);
  if (await healthy()) { log('healthy ✓'); result({ result: 'ok' }); return process.exit(0); }

  log('new version NOT healthy — rolling back to ' + P.prev.slice(0, 7));
  stopPid(pid); await sleep(2000);
  try { execFileSync('git', ['reset', '--hard', P.prev], { cwd: P.root, stdio: 'ignore' }); } catch (e) { log('git reset failed: ' + e.message); }
  if (P.npm) npmInstall();
  pid = start(); log('started previous version pid ' + pid);
  const ok = await healthy();
  log(ok ? 'previous version healthy — rollback complete' : 'previous version also unhealthy!');
  result({ result: ok ? 'rolled_back' : 'broken' });
  process.exit(0);
})().catch(e => { log('updater crashed: ' + e.stack); result({ result: 'broken', error: e.message }); });
