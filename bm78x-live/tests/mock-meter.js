/* A pretend BM788BT behind navigator.bluetooth, loaded into the page before its own scripts.
   It builds real packets by itself, so the page's decoder is tested against something independent.
   The tests steer it through window.mock. */
(() => {
  const realNow = Date.now.bind(Date);
  const mock = window.mock = {
    code: [0, 0, 0, 0], name: 'BM78xBT', connected: false, loggedIn: false, streaming: false, silent: false,
    deadUntil: 0, dead: false, connects: 0, choosers: 0, sent: 0, commands: [], latency: 4,
    refuseConnects: 0,    // so many gatt.connect() calls fail
    dropEarly: 0,         // so many links drop right after connecting, as a real BM788BT's often do
    away: false,          // out of reach: connect() waits, as in Chrome, and all calls get through together later
    lingers: 0,           // as on Windows: a closed link lives on for so many ms, and connect() gets it back at once, useless,
                          // until it ends with an event. A link that dropped comes back the same way until it is closed.
    pieces: 0,            // cut notifications into pieces of this many bytes
    clockOffset: 0,       // the meter's clock minus the computer's, in ms
    cancelChooser: false, skew: 0,
    r: {main: 0x0C, sub: 0, count: 417, point: 3, exp: 0, unit: 0x14, digits: 4, f0: 0, f1: 0, low: 0},
    set(fields) { Object.assign(mock.r, fields); },
  };
  Date.now = () => realNow() + mock.skew;

  const crc = bytes => { let c = 0xFFFF; for (const b of bytes) { c ^= b; for (let i = 0; i < 8; i++) c = c & 1 ? (c >> 1) ^ 0xA001 : c >> 1; } return c; };
  const seal = p => { const c = crc(p.subarray(2, p.length - 4)); p.set([c & 255, c >> 8, 0xFF, 3], p.length - 4); return p; };
  const ADDRESS = [0x66, 0x55, 0x44, 0x33, 0x22, 0x11];
  function frame() {
    const r = mock.r, f = new Uint8Array(152), d = new Date(Date.now() + mock.clockOffset);
    f.set([0xFF, 1, 24, 4, 1, 2, ...ADDRESS, r.low ? 2 : 0, 0, 0, 0, 4, 0, 0, 1]); seal(f.subarray(0, 24));
    const time = d.getHours() << 22 | d.getMinutes() << 16 | d.getSeconds() << 10 | d.getMilliseconds(), date = (d.getFullYear() - 2000) << 9 | (d.getMonth() + 1) << 5 | d.getDate();
    f.set([0xFF, 2, 32, 5, 1, 0, 0, 1, time, time >> 8, time >> 16, time >> 24, date, date >> 8, r.f0, r.f1, 0, 1, r.main, 0, r.sub, r.count, r.count >> 8, r.count >> 16, r.point, r.exp, r.unit, r.digits], 24);
    seal(f.subarray(24, 56));
    return f;
  }
  mock.emit = () => {
    const f = frame(), size = mock.pieces || f.length; mock.sent++;
    for (let i = 0; i < f.length; i += size) for (const c of listening) { c.value = new DataView(f.slice(i, i + size).buffer); c.dispatchEvent(new Event('characteristicvaluechanged')); }
  };
  mock.drop = () => { if (mock.connected) { mock.deadUntil = mock.lingers && !mock.dead ? Infinity : 0; mock.connected = mock.loggedIn = mock.streaming = false; device.dispatchEvent(new Event('gattserverdisconnected')); } };
  setInterval(() => { if (mock.streaming && !mock.silent) mock.emit(); }, 100);

  const wait = () => new Promise(r => setTimeout(r, mock.latency));
  const need = () => { if (!mock.connected) throw new DOMException('GATT Server is disconnected.', 'NetworkError'); };
  let answer = new Uint8Array(32), links = 0;
  const listening = new Set();  // all that ever asked for readings, to see that the page counts each one only once
  /* As in real browsers, what one connection hands out is useless after it, also when there is a new connection. */
  function newService() {
    const own = links, need = () => { if (!mock.connected || own !== links) throw new DOMException('Characteristic is no longer valid.', 'InvalidStateError'); };
    const command = {
      async writeValueWithResponse(p) {
        need(); await wait(); need();
        const code = p[11] | p[12] << 8, args = [...p.slice(14, 28)];
        if (p.length !== 32 || String(seal(p.slice())) !== String(p)) throw new Error('bad packet from the page');
        mock.commands.push({code, args: args.slice(0, 7)});
        const say = (c, a, id = 1) => { const r = new Uint8Array(32); r.set([0xFF, 1, 32, 2, 1, ...ADDRESS, c & 255, c >> 8, id, ...a]); setTimeout(() => { answer = seal(r); }, mock.latency * 4); };
        const known = {0x0004: [5, 0, 1], 0x0010: args, 0x0101: ADDRESS};
        if (code === 0x0151) { mock.loggedIn = String(args.slice(0, 4)) === String(mock.code); mock.loggedIn ? say(code, args) : say(0x8001, [0x51, 1, 3, 0]); }
        else if (!mock.loggedIn && code !== 0x0101) say(0x8000, [code & 255, code >> 8], 0);
        else known[code] ? say(code, known[code]) : say(0x8001, [code & 255, code >> 8, 5, 0]);
        if (code === 0x0010 && mock.loggedIn) {  // whole seconds only: the milliseconds run on, as in a real BM788BT
          const now = Date.now(), [s, m, h, day, , month, year] = args;
          mock.clockOffset = new Date(2000 + year, month - 1, day, h, m, s).getTime() + (((now + mock.clockOffset) % 1000) + 1000) % 1000 - now;
        }
      },
      async readValue() { need(); await wait(); need(); return new DataView(answer.slice().buffer); },
    };
    const notify = Object.assign(new EventTarget(), {async startNotifications() { need(); await wait(); need(); mock.streaming = mock.loggedIn; listening.add(notify); return notify; }});
    return {async getCharacteristic(uuid) { need(); return uuid.startsWith('0003cdd4') ? command : notify; }};
  }
  const device = Object.assign(new EventTarget(), {get name() { return mock.name; }, gatt: {
    get connected() { return mock.connected; },
    async connect() {
      mock.connects++;
      if (performance.now() < mock.deadUntil) { mock.connected = mock.dead = true; clearTimeout(mock.ending); if (mock.deadUntil < Infinity) mock.ending = setTimeout(mock.drop, mock.deadUntil - performance.now()); return this; }
      mock.dead = false;
      do await new Promise(r => setTimeout(r, 40 + mock.latency)); while (mock.away);
      if (mock.refuseConnects > 0) { mock.refuseConnects--; throw new DOMException('Connection failed for unknown reason.', 'NetworkError'); }
      mock.connected = true; links++;
      if (mock.dropEarly > 0) { mock.dropEarly--; setTimeout(mock.drop, 30); }
      return this;
    },
    disconnect() { if (mock.connected) { clearTimeout(mock.ending); if (!mock.dead || mock.deadUntil === Infinity) mock.deadUntil = performance.now() + mock.lingers; mock.connected = mock.loggedIn = mock.streaming = false; setTimeout(() => device.dispatchEvent(new Event('gattserverdisconnected'))); } },
    async getPrimaryService() { need(); if (mock.dead) await new Promise(() => {}); await wait(); need(); return newService(); },
  }});
  Object.defineProperty(navigator, 'bluetooth', {configurable: true, value: {
    async getAvailability() { return true; },
    async requestDevice(options) {
      mock.choosers++; mock.options = options;
      if (mock.cancelChooser) throw new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError');
      return device;
    },
  }});
})();
