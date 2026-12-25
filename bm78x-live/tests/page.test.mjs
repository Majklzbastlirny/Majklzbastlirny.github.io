/* Drives the real page in Chrome against a pretend meter. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { availableParallelism } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, serve, sleep } from './chrome.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PAGE = readFileSync(ROOT + 'index.html', 'utf8'), MOCK = readFileSync(new URL('mock-meter.js', import.meta.url), 'utf8');
const CSV = `(() => { const make = URL.createObjectURL; window.files = []; URL.createObjectURL = b => { files.push(b); return make(b); }; HTMLAnchorElement.prototype.click = function () { files.at(-1).fileName = this.download; }; })()`;
const OHMS = {main: 0x0D, sub: 0, count: 95000, point: 3, exp: 0, unit: 4, digits: 5, f0: 0x10}, VOLTS = {main: 3, sub: 1, count: 12345, point: 1, exp: 0, unit: 2, digits: 5, f0: 0x10};
const LIVE = `document.body.dataset.state === 'live'`;
/* The page redraws soon after a reading, but on a busy computer not at once. So wait for what it should show, not for a time. */
const SHOWN = `(parseInt(document.getElementById('since').textContent.replace(/\\D*since.*/, '').replace(/\\D/g, '')) || 0)`, readings = n => `${SHOWN} >= ${n}`;
const logShows = n => `parseInt(document.getElementById('logInfo').textContent) === ${n}`;
const count = async (page, id = 'since') => parseInt((await page.text(id)).split('since')[0].replace(/\D/g, '')) || 0;
const allCounted = async page => { await page.eval('mock.silent = true'); await page.until(`${SHOWN} >= mock.sent`); await sleep(200); assert.equal(await count(page), await page.eval('mock.sent')); };

describe('page', {concurrency: Math.min(10, 2 + (availableParallelism() >> 1))}, () => {  // they mostly wait
  let chrome, site;
  before(async () => { chrome = await launch(); site = await serve(ROOT, '/bm78x-live/'); });
  after(async () => { await chrome.close(); site.close(); });

  async function openPage(options) {
    const page = await chrome.newPage({...options, scripts: [MOCK, CSV, ...(options.scripts ?? [])]});
    page.set = fields => page.eval(`mock.set(${JSON.stringify(fields)})`);
    page.open = async (query = '') => { await page.goto(site.url + query); };
    page.connect = async (setup = '') => { await page.open(); await page.eval(setup || '0'); await page.click('connect'); await page.until(LIVE); };
    page.csv = async id => { const n = await page.eval('files.length'); await page.click(id); await page.until(`files.length > ${n} && files.at(-1).fileName`); return page.eval('files.at(-1).arrayBuffer().then(b => ({name: files.at(-1).fileName, bom: String(new Uint8Array(b).slice(0, 3)), text: new TextDecoder().decode(b)}))'); };
    return page;
  }
  /* One scenario: a fresh browser profile with the pretend meter. No page errors, and nothing is asked of other hosts. */
  const scenario = (name, options, run) => it(name, {timeout: 45000}, async () => {
    if (!run) [options, run] = [{}, options];
    const page = await openPage(options);
    await run(page);
    assert.deepEqual(page.errors, []); assert.deepEqual(page.requests.filter(url => /^\w+:\/\/(?!localhost:|\/)/.test(url)), []);
    await page.close();
  });

  /* The slowest ones first, so that the others fit in beside them. */
  scenario('waits for a meter that went away and then uses a single link', async page => {
    await page.connect(); await page.eval('mock.away = true; mock.commands = []; mock.drop()'); await sleep(11000);
    assert.deepEqual(await page.eval('[mock.connects, mock.commands.length, document.body.dataset.state]'), [2, 0, 'lost'], 'one request is waiting');
    await page.eval('mock.away = false'); await page.until(LIVE); await sleep(1500); await allCounted(page);
    assert.deepEqual(await page.eval('mock.commands.map(c => c.code)'), [0x0101, 0x0151, 0x0004]);
  });

  scenario('dims the display when readings stop, then starts over', async page => {
    await page.connect(); await page.until(readings(5)); await page.eval('mock.silent = true'); await sleep(3500);
    assert.equal(await page.eval(`document.getElementById('lcd').classList.contains('stale')`), false, 'some functions pause for over 3 s');
    await page.until(`document.getElementById('lcd').classList.contains('stale')`, 4000);
    await page.until('mock.connects === 2', 15000);
  });

  scenario('gives capacitance the time it needs to find its range', async page => {
    const stale = `document.getElementById('lcd').classList.contains('stale')`;
    await page.open(); await page.set({main: 0x0E, sub: 0, count: 47, point: 2, exp: -9, unit: 6, digits: 4}); await page.click('connect'); await page.until(readings(3));
    await page.eval('mock.silent = true; mock.skew = 6000'); await sleep(1300); assert.equal(await page.eval(stale), false, 'a real BM788BT was silent for 5.9 s');
    await page.eval('mock.skew = 11000'); await page.until(stale, 2500);
  });

  scenario('gives advice when nothing answers and keeps trying; after Cancel it offers the list again', async page => {
    await page.open(); await page.eval('mock.refuseConnects = 1000'); await page.click('connect'); await sleep(8000);
    assert.equal(await page.eval(`document.getElementById('notice').hidden`), true); await page.until(`!document.getElementById('notice').hidden`, 3500);
    assert.match(await page.text('noticeText'), /isn't answering.*keeps trying/); assert.equal(await page.eval('document.body.dataset.state'), 'connecting');
    await page.click('connect'); await page.eval('mock.refuseConnects = 1000'); await page.click('connect'); await sleep(300); assert.equal(await page.eval('mock.choosers'), 2);
    await page.eval('mock.refuseConnects = 0'); await page.until(LIVE); assert.equal(await page.eval(`document.getElementById('notice').hidden`), true);
  });

  scenario('gets past the leftover links that Windows hands out', async page => {
    await page.connect('mock.lingers = 3300'); await page.click('connect'); await sleep(300);
    await page.click('connect'); await page.until(LIVE); assert.deepEqual(await page.eval('[mock.connects, mock.choosers]'), [3, 1], 'waits for the end of the closed link, and knows the meter');
    await page.eval('mock.drop()'); await page.until(`document.body.dataset.state === 'lost'`); await page.until(LIVE);
    assert.equal(await page.eval('mock.connects'), 6, 'closes the link that came back, waits for its end, connects');
  });
  scenario('gets past a leftover link that takes much longer than usual to end', async page => {
    await page.connect('mock.lingers = 7000'); await page.click('connect'); await sleep(300); await page.click('connect'); await page.until(LIVE, 8500);
    assert.equal(await page.eval('mock.connects'), 4, 'closes it after six seconds, gets it once more, waits for its end, connects');
  });

  scenario('leads back to the tools site, top left, unless it is installed', async page => {
    await page.open(); const links = `[...document.querySelectorAll('.site-nav a')]`;
    const press = async i => {
      const [x, y] = await page.eval(`(b => [b.x + b.width / 2, b.y + b.height / 2])(${links}[${i}].getBoundingClientRect())`);
      await page.mouse('mousePressed', x, y); await page.mouse('mouseReleased', x, y);
    };
    assert.deepEqual(await page.eval(`${links}.map(a => [a.textContent, a.getAttribute('href')])`), [['← Tools', '../index.html'], ['· No warranty', '../index.html#disclaimer']]);
    const [left, top] = await page.eval(`(b => [b.left, b.top])(${links}[0].getBoundingClientRect())`); assert.ok(left < 50 && top < 30, `${left}, ${top}`);
    await press(0); await page.until(`document.title === 'Tools' && scrollY === 0`);
    await page.open(); await press(1); await page.until(`document.title === 'Tools' && scrollY > 0`);
    assert.match(PAGE, /@media\(display-mode:standalone\),\(display-mode:fullscreen\)\{\.site-nav\{display:none\}\}/);
  });

  scenario('is dark, whatever the system prefers', async page => {
    for (const value of ['light', 'dark']) {
      await page.cdp('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value}]}); await page.open();
      const [scheme, ...colours] = await page.eval(`[getComputedStyle(document.documentElement).colorScheme, ...['body', '#face', '.panel'].map(s => getComputedStyle(document.querySelector(s)).backgroundColor)]`);
      assert.equal(scheme, 'dark'); for (const c of colours) assert.ok(Math.max(...c.match(/\d+/g)) < 50, c);
    }
  });

  it('is one self-contained page, and has all it needs offline', () => {
    const files = [...PAGE.matchAll(/ (?:src|href)="([^"]+)"/g)].map(m => m[1]).filter(f => !f.startsWith('../index.html')), kept = eval(readFileSync(ROOT + 'sw.js', 'utf8').match(/const FILES = (\[.*?\]);/s)[1]);
    assert.deepEqual(files, ['manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png']);
    assert.deepEqual(files.filter(f => !kept.includes(f)), []); assert.deepEqual(kept.filter(f => !existsSync(ROOT + f)), []);
  });

  scenario('connects although the first links drop', async page => {
    await page.connect('mock.refuseConnects = 1; mock.dropEarly = 2');
    assert.equal(await page.eval('mock.connects'), 4);
    assert.equal(await page.text('status'), 'Connected to BM78xBT');
    assert.equal(await page.eval(`document.getElementById('notice').hidden`), true);
    await page.until(`document.getElementById('iFw').textContent === '1.0.5'`);
    await page.until(`document.getElementById('digits').ariaLabel === 'Temp T1 41.7 °C'`, 1000);
    const {filters, optionalServices} = await page.eval('({filters: mock.options.filters.map(f => f.namePrefix ?? f.manufacturerData[0].companyIdentifier), optionalServices: mock.options.optionalServices})');
    assert.deepEqual([filters, optionalServices], [[0x0131, 'BM78'], ['0003cdd0-0000-1000-8000-00805f9b0131']]);
  });

  scenario('asks for the code when it is refused, frees the meter, and remembers the right one', async page => {
    await page.open(); await page.eval('mock.code = [1, 2, 3, 4]'); await page.click('connect');
    await page.until(`!document.getElementById('codeForm').hidden`);
    assert.match(await page.text('noticeText'), /refused the code 0000/);
    assert.deepEqual(await page.eval('[mock.connected, document.body.dataset.state, document.activeElement.id]'), [false, 'off', 'code']);
    await page.eval(`document.getElementById('code').value = '1234'; document.getElementById('codeForm').requestSubmit()`); await page.until(LIVE);
    assert.equal(await page.eval(`document.getElementById('notice').hidden`), true);
    await page.connect('mock.code = [4, 3, 2, 1]');  // after a reload, and with the other digit order
    assert.equal(await page.eval(`document.getElementById('codeForm').hidden`), true);
  });

  scenario('cancelling while connecting is quiet and leaves nothing open', async page => {
    await page.open(); await page.eval('mock.latency = 120'); await page.click('connect'); await sleep(350);
    assert.equal(await page.text('connect'), 'Cancel');
    await page.click('connect'); await sleep(900);
    assert.deepEqual(await page.eval(`[document.body.dataset.state, mock.connected, document.getElementById('notice').hidden, mock.connects]`), ['off', false, true, 1]);
    await page.eval('mock.latency = 4'); await page.click('connect'); await page.until(LIVE);
  });

  scenario('leaves the meter alone after giving up on it', async page => {
    const settled = async state => { await page.eval('mock.away = false'); await sleep(400); assert.deepEqual(await page.eval('[mock.connected, document.body.dataset.state]'), [false, state]); };
    await page.connect(); await page.eval('mock.away = true; mock.drop()'); await sleep(800); await page.click('connect'); await settled('off');
    await page.open(); await page.until(readings(1)); const logged = await page.text('logInfo'); await page.eval('mock.away = true'); await page.click('connect'); await sleep(300); await page.click('demo'); await settled('demo');
    assert.equal(await page.text('logInfo'), logged);
  });

  scenario('closing the list says what to check', async page => {
    await page.open(); await page.eval('mock.cancelChooser = true'); await page.click('connect'); await page.until(`!document.getElementById('notice').hidden`);
    assert.match(await page.text('noticeText'), /No meter was chosen.*hold Δ/);
  });

  scenario('reconnects after a drop and continues the same chart, counting each reading once', async page => {
    await page.connect(); await page.until(readings(10));
    await page.eval('mock.latency = 100; mock.drop()'); await page.until(`document.body.dataset.state === 'lost'`);  // about as slow as a real one
    await page.until(`document.getElementById('lcd').classList.contains('stale') && /^Last reading \\d\\d:\\d\\d:\\d\\d$/.test(document.getElementById('age').textContent)`);  // an old value must not look live
    await page.until(LIVE); await sleep(1000); await allCounted(page);
    assert.equal(await count(page, 'logInfo'), await page.eval('mock.sent'));
  });

  scenario('reads notifications that arrive in pieces', async page => {
    await page.connect('mock.pieces = 20'); await page.until(readings(20)); await allCounted(page);
  });

  scenario('a change of range stays on one chart with true extremes', async page => {
    await page.open(); await page.set(OHMS); await page.click('connect'); await page.until(readings(6));
    await page.set({count: 10500, point: 1, exp: 3}); await page.until(`document.getElementById('sMax').textContent === '1.0500 kΩ'`);
    assert.deepEqual(await Promise.all(['sMin', 'sMax', 'sSpan', 'chartTitle'].map(page.text)), ['950.00 Ω', '1.0500 kΩ', '100.00 Ω', 'Resistance over time']);
    const labels = await page.eval(`[...document.querySelectorAll('#chart text')].map(t => t.textContent)`);
    assert.ok(labels.includes('kΩ') && labels.includes('1.00'), labels.join(' '));
  });

  scenario('the table shows extremes with the digits of the meter, in every range', async page => {
    await page.open(); await page.set(OHMS); await page.click('connect'); await page.until(readings(4)); await page.eval(`document.getElementById('table').open = true`);
    for (const [fields, shown] of [[{count: 50005, point: 1, exp: 3}, '5.0005 kΩ'], [{count: 12345, point: 2}, '12.345 kΩ']]) {
      await page.set(fields); await page.until(`[...document.querySelectorAll('#table tbody tr')].some(r => r.cells[1].textContent === '${shown}' && r.cells[3].textContent === '${shown}')`);
    }
    const all = await page.text('table'); for (const shown of ['950.00 Ω', '5.0005 kΩ', '12.345 kΩ']) assert.ok(all.includes(shown), `${shown} in ${all}`);
  });

  scenario('turning the dial starts a new chart and the log keeps both', async page => {
    await page.connect(); await page.until(readings(8)); await page.eval(`mock.silent = true; mock.set(${JSON.stringify(VOLTS)}); for (let i = 0; i < 3; i++) mock.emit()`);
    await page.until(`document.getElementById('fn').textContent === 'DC V' && ${SHOWN} === 3`); assert.equal(await count(page, 'logInfo'), await page.eval('mock.sent'));
    assert.equal(await page.text('chartTitle'), 'DC V over time');
    await page.eval('mock.silent = false'); await page.set({f0: 0x50}); await page.until(`document.getElementById('chartTitle').textContent === 'DC V relative over time'`);
  });

  scenario('draws every kind of measurement, also when it starts with OL', async page => {
    await page.connect(); await page.eval(`mock.silent = true; document.getElementById('table').open = true`);
    const wrong = await page.eval(`(async () => {
      const text = id => document.getElementById(id).textContent, wrong = [];
      for (const [main, unit, exp] of [[2, 2, 0], [3, 2, 0], [4, 2, -3], [5, 3, -6], [6, 3, -3], [7, 3, 0], [12, 20, 0], [13, 4, 6], [14, 6, -9], [15, 4, 0], [16, 2, 0], [17, 5, -9], [18, 10, 0], [19, 8, 3], [34, 0, 0], [35, 8, 0]]) for (const f1 of [0x20, 0]) {
        mock.set({main, sub: 0, unit, exp, count: 12345, point: 2, digits: 5, f0: 0, f1}); mock.emit();
        const right = () => text('chartTitle') === text('fn') + ' over time' && text('digits').startsWith(document.getElementById('unit').textContent) && text('chart').includes('Nothing to draw here') === !!f1;
        for (let i = 0; i < 100 && !right(); i++) await new Promise(r => setTimeout(r, 20));
        if (!right()) wrong.push([main, f1, text('fn'), text('chart')]);
      }
      return wrong;
    })()`);
    assert.deepEqual(wrong, []);
  });

  scenario('warnings, words and held values stay out of chart and statistics', async page => {
    await page.open(); await page.set({main: 0, sub: 0, count: 2, point: 0, unit: 0, f0: 4}); await page.click('connect'); await page.until(LIVE); await page.until(`document.getElementById('chart').textContent.includes('Nothing to draw here')`);
    await page.set(VOLTS); await page.until(readings(6));
    await page.set({main: 0, sub: 0, count: 2, point: 0, unit: 0, f0: 4}); await page.until(`document.getElementById('fn').textContent === 'Wrong input jack'`); await sleep(300);
    const n = await count(page); assert.ok(n >= 6, 'the wrong-jack warning must not wipe the chart'); assert.equal(await page.text('unit'), '');
    await page.set({...VOLTS, count: 60000, f0: 0x30}); await page.until(`document.getElementById('flags').textContent.includes('HOLD')`); await sleep(400);
    assert.deepEqual([await page.text('sMax'), await page.text('chartTitle')], ['1.2345 V', 'DC V over time']);
    await page.set({f0: 0x10, f1: 0x20}); await page.until(`document.getElementById('digits').ariaLabel === 'DC V OL V'`);
    await page.set({main: 0x22, sub: 1, count: 10, point: 0, unit: 0, f0: 4, f1: 0}); await page.until(`document.getElementById('chart').textContent.includes('Nothing to draw here')`);
  });

  scenario('a low battery shows on the display, in the meter panel and in the log', async page => {
    const until = text => page.until(`document.getElementById('iBat').textContent === '${text}'`), flags = async () => (await page.csv('saveLog')).text.trim().split('\r\n').slice(1).map(row => row.split(/[;,]/).find(cell => /^AUTO/.test(cell)));
    await page.open(); await page.set({...VOLTS, count: 0}); await page.click('connect'); await until('OK'); await sleep(400); assert.equal(await page.text('flags'), 'AUTO');
    await page.set({low: 1}); await until('Low'); await sleep(400); assert.equal(await page.text('flags'), 'AUTOLOW-BATTERY');
    await page.set({low: 0}); await until('OK'); await sleep(400); assert.equal(await page.text('flags'), 'AUTO'); await page.click('connect');
    const logged = await flags(); assert.match(logged.join(), /^(AUTO,)+(AUTO LOW-BATTERY,)+(AUTO,?)+$/);
    await page.open(); await page.until(readings(1)); assert.deepEqual(await flags(), logged, 'also after a reload');
  });

  scenario('CREST draws no line from its MAX to its MIN and has no average', async page => {
    const lines = () => page.eval(`document.querySelector('#chart path').getAttribute('d').split('M').length - 1`), shows = text => page.until(`document.getElementById('digits').ariaLabel === '${text}'`);
    await page.open(); await page.set(VOLTS); await page.click('connect'); await page.until(readings(4)); await page.set({f1: 0x1E}); await page.until(`document.getElementById('flags').textContent.includes('REC')`); assert.equal(await lines(), 1, 'REC does not break the line');
    await page.set({main: 6, sub: 1, count: 62, point: 3, exp: -3, unit: 3, digits: 4, f0: 0x80, f1: 8}); await shows('DC mA 6.2 mA'); await sleep(300); assert.equal(await lines(), 1);
    await page.set({count: -59, f1: 0x44}); await shows('DC mA -5.9 mA'); await sleep(300); await page.set({count: 65, f1: 8}); await shows('DC mA 6.5 mA'); await sleep(300);
    assert.equal(await lines(), 3); assert.deepEqual([await page.text('chartTitle'), await page.text('sMax'), await page.text('sAvg'), await page.text('sMin'), await page.text('sSpan')], ['DC mA peak over time', '6.5 mA', '–', '-5.9 mA', '12.4 mA']);
    await page.eval(`document.getElementById('table').open = true`); await page.until(`document.querySelector('#table tbody tr')`);
    assert.deepEqual(new Set(await page.eval(`[...document.querySelectorAll('#table tbody tr')].map(row => row.cells[2].textContent)`)), new Set(['–']));
  });

  scenario('a single number between two overloads is a dot on the chart', async page => {
    await page.open(); await page.set({...OHMS, f1: 0x20}); await page.click('connect'); await page.until(LIVE); await page.eval('mock.silent = true');
    await page.eval(`mock.set({f1: 0}); mock.emit(); mock.set({f1: 0x20}); mock.emit()`); await page.until(readings(1));
    assert.match(await page.eval(`document.querySelector('#chart path').getAttribute('d')`), /^M[\d.]+,[\d.]+h0$/);
  });

  scenario('a reload brings back log, chart and last reading, and carries on', async page => {
    await page.connect(); await page.until(readings(15)); await page.click('connect'); await page.until(logShows('mock.sent'));
    const [n, logged] = [await count(page), await count(page, 'logInfo')];
    await page.open(); await page.until(readings(1));
    assert.deepEqual([await count(page), await count(page, 'logInfo')], [n, logged]);
    assert.equal(await page.eval(`document.getElementById('lcd').classList.contains('stale')`), true); assert.match(await page.text('age'), /^Last reading/);
    await page.click('connect'); await page.until(LIVE); await page.until(readings(n + 5));
    await page.click('connect'); await sleep(300); await page.open(); await page.eval('mock.skew = 700000'); await page.until(readings(1)); await page.click('connect'); await page.until(LIVE);
    await page.until(`${SHOWN} <= mock.sent`);  // an old measurement is not continued
    assert.ok(await count(page, 'logInfo') > n);
  });

  scenario('reloading or closing the page right after a reading loses nothing', async page => {
    const others = []; let sent = 0; await page.open();
    for (let i = 0; i < 6; i++) {
      await page.click('connect'); await page.until(LIVE); await page.until(readings(4)); await page.eval('mock.silent = true'); await sleep(50);
      sent += await page.eval('mock.sent');
      if (i % 2) await page.open();
      else { await page.close(); others.push(page = await openPage({context: page.context})); await page.open(); }
      await page.until(readings(1)); assert.equal(await count(page, 'logInfo'), sent, `round ${i}`);
    }
    const rows = (await page.csv('saveLog')).text.trim().split('\r\n').slice(1);
    assert.equal(rows.length, await count(page, 'logInfo')); assert.equal(new Set(rows).size, rows.length, 'no reading twice');
    await page.close(); assert.deepEqual(others.flatMap(p => p.errors), []);
  });

  scenario('keeps logging in the background, and two open tabs share one log', async page => {
    await page.connect(); const other = await openPage({context: page.context}); await other.open(); await other.cdp('Page.bringToFront');
    assert.equal(await page.eval('document.hidden'), true); const before = await page.eval('mock.sent'); await sleep(3500);
    await page.eval('mock.silent = true'); const n = await page.eval('mock.sent'); assert.ok(n > before + 1);
    await page.cdp('Page.bringToFront'); await page.click('connect'); await page.until(logShows(n));
    await other.cdp('Page.bringToFront'); await other.click('connect'); await other.until(LIVE); await sleep(1000); await other.click('connect');
    const all = n + await other.eval('mock.sent'); await other.until(logShows(all));
    await page.cdp('Page.bringToFront'); await page.open(); await page.until(readings(1)); assert.equal(await count(page, 'logInfo'), all);
    assert.deepEqual(other.errors, []); await other.close();
  });

  scenario('the demo is never logged', async page => {
    await page.open('?demo'); await page.until(readings(1700)); await sleep(500);
    assert.deepEqual([await page.text('logInfo'), await page.eval('document.body.dataset.state')], ['Nothing logged yet', 'demo']);
    assert.match((await page.csv('saveChart')).name, /^demo-chart-/);
    await page.click('connect'); await page.until(LIVE); await page.until(`${SHOWN} <= mock.sent`);  // real readings start their own chart
    await page.click('connect'); await sleep(300); const sent = await page.eval('mock.sent'); await page.open(); await page.until(readings(1)); assert.equal(await count(page), sent);
  });

  scenario('CSV in both number formats', async page => {
    await page.open(); await page.set({...VOLTS, count: -12345, f1: 0x40}); await page.click('connect'); await page.until(readings(8)); await page.set({count: 1, f1: 0x60}); await sleep(400); await page.click('connect');
    await page.eval(`document.querySelector('[data-setting=commas]').checked || document.querySelector('[data-setting=commas]').click()`);
    const comma = await page.csv('saveLog'), rows = comma.text.trim().split('\r\n');
    assert.equal(comma.bom, '239,187,191'); assert.match(comma.name, /^bm78x-log-\d{4}-\d\d-\d\d-\d{6}\.csv$/);
    assert.equal(rows[0], 'time;function;value;unit;display;flags;meter_rtc');
    assert.match(rows[1], /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d{3};DC V;-1,2345;V;-1,2345;AUTO;\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d{3}$/);
    assert.match(rows.at(-1), /;DC V;;V;-OL;AUTO;/);
    await page.until(logShows(rows.length - 1));
    await page.eval(`document.querySelector('[data-setting=commas]').click()`);
    const point = (await page.csv('saveLog')).text.trim().split('\r\n');
    assert.match(point[1], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3},DC V,-1\.2345,V,-1\.2345,AUTO,\d{4}-/);
  });

  scenario('pause, zoom, inspect and return to live', async page => {
    await page.connect(); await page.until(readings(25));
    const box = await page.eval(`(() => { const s = document.getElementById('chart'); s.scrollIntoView({block: 'center'}); const b = s.getBoundingClientRect(); return {x: b.x, y: b.y, w: b.width, h: b.height}; })()`), y = box.y + box.h / 2;
    const drag = async (from, to) => { await page.mouse('mousePressed', box.x + from, y); await page.mouse('mouseMoved', box.x + to, y, {}); await page.mouse('mouseReleased', box.x + to, y); };
    await page.mouse('mouseMoved', box.x + 90, y); await page.until(`!document.getElementById('tip').hidden`); assert.match(await page.text('tip'), /41\.7 °C\d\d:\d\d:\d\d/);
    await drag(100, 101); assert.equal(await page.text('pause'), 'Pause chart', 'a plain click does not stop the chart');
    await page.click('pause'); await drag(100, 101); assert.equal(await page.text('pause'), 'Back to live', 'a click does not undo a pause');
    await page.click('pause'); await drag(80, 260); assert.equal(await page.text('pause'), 'Back to live'); await sleep(200);
    const zoomed = (await page.csv('saveChart')).text.trim().split('\r\n').length - 1, all = await count(page); assert.ok(zoomed > 3 && zoomed < all, `${zoomed} of ${all}`);
    await page.eval(`document.getElementById('chart').focus()`); await page.key('ArrowLeft'); await page.until(`!document.getElementById('tip').hidden`);
    await page.key('Escape'); assert.equal(await page.text('pause'), 'Pause chart');
    await page.click('pause'); await page.set(VOLTS); await page.until(`document.getElementById('chartTitle').textContent === 'DC V over time'`); assert.equal(await page.text('pause'), 'Pause chart', 'a new chart is live');
    await page.eval(`document.getElementById('table').open = true`); await page.until(`document.querySelectorAll('#table tbody tr').length > 0`);
    assert.match(await page.eval(`document.querySelector('#table tbody tr').textContent`), /1\.2345 V1\.23450 V1\.2345 V/);
  });

  scenario('sets the clock only when it is wrong and allowed', async page => {
    await page.connect('mock.clockOffset = -1e11 + 763'); await page.until('mock.commands.some(c => c.code === 0x0010)');
    const [args, now] = await page.eval('[mock.commands.find(c => c.code === 0x0010).args, [new Date().getHours(), new Date().getDate(), new Date().getMonth() + 1, new Date().getFullYear() - 2000]]');
    assert.deepEqual([args[2], args[3], args[5], args[6]], now);
    await page.until('Math.abs(mock.clockOffset) <= 550', 500);  // the best that whole seconds allow
    await page.click('connect'); await sleep(300); await page.eval('mock.commands = []'); await page.click('connect'); await page.until(LIVE); await sleep(1500);
    assert.deepEqual(await page.eval('mock.commands.map(c => c.code)'), [0x0101, 0x0151, 0x0004], 'already right: not touched');
    await page.eval(`document.querySelector('[data-setting=setClock]').click(); mock.clockOffset = -1e11; mock.commands = []; mock.drop()`); await page.until(`${LIVE} && mock.commands.some(c => c.code === 4)`); await sleep(1500);
    assert.equal(await page.eval('mock.commands.some(c => c.code === 0x0010)'), false);
    await page.eval('mock.clockOffset -= 600; mock.emit()');
    await page.click('setClock'); await page.until('mock.commands.some(c => c.code === 0x0010)'); await page.until('Math.abs(mock.clockOffset) <= 550', 500);
  });

  scenario('logging can be switched off, and clearing asks first', async page => {
    await page.connect(); await page.until(readings(8)); const n = await page.eval(`document.querySelector('[data-setting=logging]').click(); mock.sent`);
    await page.until(logShows(n)); await sleep(500); assert.equal(await count(page, 'logInfo'), n);
    page.acceptDialogs = false; await page.click('clear'); await sleep(200); assert.equal(await count(page, 'logInfo'), n);
    page.acceptDialogs = true; await page.click('clear'); await page.until(`document.getElementById('logInfo').textContent === 'Nothing logged yet'`);
    assert.match(page.dialogs[0].message, /Delete all \d+ readings/);
    await page.open(); await sleep(400); assert.equal(await page.text('logInfo'), 'Nothing logged yet');
    assert.equal(await page.eval(`document.querySelector('[data-setting=logging]').checked`), false, 'the choice is remembered');
  });

  scenario('says so when the log cannot be stored, and keeps it for the CSV', {scripts: [`IDBObjectStore.prototype.add = () => { throw new DOMException('full', 'QuotaExceededError'); }`]}, async page => {
    await page.connect(); await page.until(readings(55)); await page.until(`!document.getElementById('notice').hidden`);
    assert.match(await page.text('noticeText'), /can't store the log/);
    assert.ok((await page.csv('saveLog')).text.trim().split('\r\n').length > 55);
    await page.open(); assert.equal(page.dialogs[0].type, 'beforeunload');
  });

  scenario('other meters can be picked', async page => {
    await page.connect(); await page.click('other'); await page.until('mock.choosers === 2'); await page.until(LIVE);
    assert.equal(await page.text('iName'), 'BM78xBT');
  });

  for (const cloudflare of [true, false]) scenario(`on ${cloudflare ? 'Cloudflare' : 'GitHub'} Pages: updates on the next visit, works offline, leaves other tools alone`, async page => {
    const own = await serve(ROOT, '/bm78x-live/', cloudflare);  // a server of its own, to be switched off
    await page.goto(own.url + 'index.html'); await page.eval(`caches.open('another-tool').then(c => c.put('x', new Response('x')))`);  // as the landing page links to it
    assert.equal(await page.eval('location.pathname'), cloudflare ? '/bm78x-live/' : '/bm78x-live/index.html');
    await page.until('navigator.serviceWorker.controller !== null');
    own.replace['index.html'] = PAGE.replace('</body>', '<script>window.updated = true</script></body>');
    await page.goto(own.url + 'index.html'); assert.equal(await page.eval('window.updated'), true, 'an update shows on the next visit');
    assert.deepEqual(own.missing, []); own.close(); await assert.rejects(fetch(own.url));
    for (const address of ['?demo', 'index.html?demo']) {
      await page.goto(own.url + address); await page.until(readings(1700)); assert.equal(await page.eval('window.updated'), true, 'offline uses the newest complete set');
    }
    assert.deepEqual((await page.eval('caches.keys()')).sort(), ['another-tool', 'bm78x-live']);
  });

  scenario('explains itself in browsers without Bluetooth, and the demo still runs', {scripts: [`delete navigator.bluetooth; Object.defineProperty(navigator, 'bluetooth', {value: undefined})`]}, async page => {
    await page.open(); assert.match(await page.text('noticeText'), /no Web Bluetooth.*Chrome or Edge/);
    await page.click('connect'); assert.equal(await page.eval('document.body.dataset.state'), 'off');
    await page.click('demo'); await page.until(readings(1700));
  });

  scenario('also runs when index.html is opened as a file', async page => {
    await page.goto(pathToFileURL(ROOT + '/index.html').href); await page.click('connect'); await page.until(LIVE); await page.until(readings(5));
    assert.ok(await count(page, 'logInfo') >= 5);
  });

  scenario('shows the date of the meter only when it is wrong', async page => {
    await page.connect(); await page.until(`/^\\d\\d:\\d\\d:\\d\\d$/.test(document.getElementById('iClock').textContent)`);
    await page.eval(`document.querySelector('[data-setting=setClock]').click(); mock.clockOffset = new Date(2023, 1, 8) - Date.now()`); await page.until(`document.getElementById('iClock').textContent.startsWith('2023-02-08 00:00:0')`);
  });

  for (const [width, height] of [[320, 640], [390, 844], [844, 390], [820, 1180], [1280, 900]]) {
    scenario(`fits ${width} x ${height} with the longest texts`, {width, height, mobile: width < 900}, async page => {
      await page.open(); await page.set({main: 4, sub: 2, count: -599999, point: 3, exp: -3, unit: 2, digits: 6, f0: 0xD8, f1: 0x5E, low: 1}); await page.click('connect'); await page.until(readings(3));
      await page.set({f0: 0xF8}); await page.until(`document.getElementById('flags').textContent.includes('HOLD')`);
      await page.eval(`document.getElementById('table').open = true; document.querySelector('[data-setting=setClock]').click(); mock.clockOffset = -1e11`); await sleep(400);
      assert.equal(await page.eval('document.documentElement.scrollWidth - document.documentElement.clientWidth'), 0, 'while live');
      await page.eval('mock.code = [9, 9, 9, 9]; mock.drop()'); await page.until(`!document.getElementById('codeForm').hidden`); await sleep(100);
      const wide = await page.eval(`[...document.querySelectorAll('body *')].filter(e => !e.closest('svg, .scroll') && e.getBoundingClientRect().right > document.documentElement.clientWidth + 1 && getComputedStyle(e).position !== 'absolute').map(e => e.id || e.tagName)`);
      assert.deepEqual([await page.eval('document.documentElement.scrollWidth - document.documentElement.clientWidth'), wide], [0, []]);
      const spill = await page.eval(`[...document.querySelectorAll('button, dd, td, #span span, h2, #fn')].filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map(e => (e.id || e.tagName) + ':' + e.textContent)`);
      assert.deepEqual(spill, []);
    });
  }

  it('asks the server for nothing that is missing', () => assert.deepEqual(site.missing.filter(p => !p.endsWith('/favicon.ico')), []));
});
