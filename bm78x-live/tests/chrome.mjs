/* A small Chrome driver for the page tests: no packages, a temporary profile, one private context per page. */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';

export const sleep = ms => new Promise(r => setTimeout(r, ms));
const chromePath = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));

/* Serves the tool in its folder of a tools site, below a stand-in for the landing page. It behaves like one of the two
   real hosts, as seen in December 2026:
   - GitHub Pages lets browsers keep everything for ten minutes, and answers 404 for what isn't there.
   - Cloudflare Pages redirects .../index.html to .../, lets browsers keep scripts and pictures for four hours, and answers
     with the landing page (and 200!) for what isn't there. */
const LANDING = '<!DOCTYPE html><title>Tools</title><h1>Tools</h1><p style="height:200vh"></p><footer id="disclaimer">No warranty</footer>';
export async function serve(root, prefix, cloudflare = false) {
  const types = {'.html': 'text/html', '.js': 'text/javascript', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml'};
  const site = {replace: {}, missing: []};
  const server = http.createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname), name = path.slice(prefix.length) || 'index.html', file = resolve(root, name);
    const reply = (code, type, body) => res.writeHead(code, {'content-type': type, 'cache-control': !cloudflare ? 'max-age=600'
      : `public, max-age=${/html|manifest/.test(type) ? 0 : 14400}, must-revalidate`}).end(body);
    if (cloudflare && path.endsWith('/index.html')) return res.writeHead(308, {location: req.url.replace('index.html', '')}).end();
    if (path === '/' || path === '/index.html') return reply(200, 'text/html', LANDING);
    if (path.startsWith(prefix) && file.startsWith(resolve(root) + sep) && existsSync(file)) return reply(200, types[extname(file)] ?? 'text/plain', site.replace[name] ?? readFileSync(file));
    site.missing.push(path);
    return cloudflare ? reply(200, 'text/html', LANDING) : reply(404, 'text/html', 'Not found');
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  site.url = `http://localhost:${server.address().port}${prefix}`;
  site.close = () => { server.closeAllConnections(); server.close(); };
  return site;
}

export async function launch() {
  if (!chromePath) throw new Error('Google Chrome not found. Set CHROME_PATH to a Chromium browser.');
  const profile = mkdtempSync(join(tmpdir(), 'bm78x-test-')), portFile = join(profile, 'DevToolsActivePort');
  const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--allow-file-access-from-files', 'about:blank'], {stdio: 'ignore'});
  for (let i = 0; i < 150 && !(existsSync(portFile) && readFileSync(portFile, 'utf8').includes('\n')); i++) await sleep(100);
  const [port, path] = readFileSync(portFile, 'utf8').split('\n');
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path.trim()}`), waiting = new Map(), listeners = new Set();
  await new Promise((ok, no) => { socket.onopen = ok; socket.onerror = no; });
  let ids = 0;
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => { waiting.set(++ids, {ok, no, method}); socket.send(JSON.stringify({id: ids, method, params, sessionId})); });
  socket.onmessage = e => {
    const m = JSON.parse(e.data);
    if (!m.id) return listeners.forEach(f => f(m));
    const {ok, no, method} = waiting.get(m.id); waiting.delete(m.id);
    m.error ? no(new Error(`${method}: ${m.error.message}`)) : ok(m.result);
  };

  async function newPage({width = 1280, height = 900, mobile = false, scheme = 'light', scripts = [], context} = {}) {
    const browserContextId = context ?? (await send('Target.createBrowserContext')).browserContextId;  // same context: same storage
    const {targetId} = await send('Target.createTarget', {url: 'about:blank', browserContextId});
    const {sessionId} = await send('Target.attachToTarget', {targetId, flatten: true});
    const cdp = (method, params) => send(method, params, sessionId);
    const page = {cdp, context: browserContextId, errors: [], dialogs: [], requests: [], acceptDialogs: true};
    const loaded = new Set();  // by navigation, as the last page may still be loading when the next one is asked for
    listeners.add(m => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Page.lifecycleEvent' && m.params.name === 'load') loaded.add(m.params.loaderId);
      if (m.method === 'Network.requestWillBeSent') page.requests.push(m.params.request.url);
      if (m.method === 'Runtime.exceptionThrown') page.errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      if (m.method === 'Page.javascriptDialogOpening') { page.dialogs.push(m.params); cdp('Page.handleJavaScriptDialog', {accept: page.acceptDialogs}); }
    });
    await Promise.all([cdp('Page.enable'), cdp('Page.setLifecycleEventsEnabled', {enabled: true}), cdp('Runtime.enable'), cdp('Network.enable'),
      cdp('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: mobile ? 2 : 1, mobile}),
      cdp('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: scheme}]})]);
    for (const source of scripts) await cdp('Page.addScriptToEvaluateOnNewDocument', {source});

    page.goto = async url => { const {loaderId} = await cdp('Page.navigate', {url}); while (!loaded.has(loaderId)) await sleep(10); };
    page.eval = async expression => {
      const r = await cdp('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true, userGesture: true});
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    const leaving = e => { if (!/navigated or closed|context/.test(e.message)) throw e; };  // the page is just being replaced: ask the next one
    page.until = async (expression, ms = 8000) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) if (await page.eval(expression).catch(leaving)) return;
      throw new Error(`still not true after ${ms} ms: ${expression}`);
    };
    page.text = id => page.eval(`document.getElementById('${id}').textContent`);
    page.click = id => page.eval(`document.getElementById('${id}').click()`);
    page.mouse = (type, x, y, more) => cdp('Input.dispatchMouseEvent', {type, x, y, button: type === 'mouseMoved' && !more ? 'none' : 'left', buttons: more ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1, ...more});
    page.key = async key => { await cdp('Input.dispatchKeyEvent', {type: 'keyDown', key}); await cdp('Input.dispatchKeyEvent', {type: 'keyUp', key}); };
    page.shot = async file => writeFileSync(file, Buffer.from((await cdp('Page.captureScreenshot', {format: 'png'})).data, 'base64'));
    page.close = () => send('Target.closeTarget', {targetId}).catch(() => { /* closed already */ });
    return page;
  }
  return {newPage, async close() {
    await Promise.race([send('Browser.close').catch(() => {}), sleep(2000)]);
    if (chrome.exitCode === null) await Promise.race([new Promise(ok => chrome.once('exit', ok)), sleep(3000)]);
    try { rmSync(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 200}); } catch { /* the system clears its temp folder */ }
  }};
}
