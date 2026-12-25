/* The protocol block of index.html, run in Node. frames.json holds real frames from a BM788BT (its Bluetooth address
   replaced), decoded independently by read_meter.py. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const B = vm.runInThisContext(read('../index.html').match(/<script id="protocol">([^]*?)<\/script>/)[1] + '\nBM78x');
const frames = JSON.parse(read('frames.json'));

const bytes = hex => Uint8Array.from(hex.replace(/\s/g, '').match(/../g), h => parseInt(h, 16));
const hex = p => Buffer.from(p).toString('hex');
const ADDRESS = [0x66, 0x55, 0x44, 0x33, 0x22, 0x11];

/* A reading packet from its fields, for the dial positions that aren't in the captured frames. */
function reading({main = 3, sub = 1, count = 0, point = 1, exp = 0, unit = 2, digits = 5, f0 = 0, f1 = 0, f2 = 0}) {
  const p = new Uint8Array(32);
  p.set([0xFF, 2, 0x20, 5, 1, 0, 0, 1, 0, 0, 0, 0, 0x48, 0x2E, f0, f1, f2, 1, main, 0, sub, count & 255, count >> 8 & 255, count >> 16 & 255, point, exp & 255, unit, digits]);
  return B.seal(p);
}
const shows = fields => { const r = B.decode(reading(fields)); return `${r.fn}: ${r.text} ${r.unit}`.trim(); };

test('real frames decode exactly like the Python reader', () => {
  for (const f of frames) {
    const packets = new B.Packets().push(bytes(f.hex + '00'.repeat(96)));
    assert.equal(packets.length, 2);
    assert.ok(B.isInfo(packets[0]) && !B.batteryLow(packets[0]) && B.isReading(packets[1]));
    const r = B.decode(packets[1]);
    assert.deepEqual([r.fn, r.shown, r.text, r.unit, B.meterClock(packets[1]).text], [f.fn, f.shown, f.text, f.unit, f.clock]);
  }
});

test('documented examples', () => {
  assert.equal(B.crc16(Buffer.from('123456789')), 0x4B37);
  assert.equal(hex(B.commandPacket([0, 0, 0, 0, 0, 0], B.GET_ADDRESS)), 'ff0120010100000000000001010100000000000000000000000000001135ff03');
  assert.equal(hex(B.commandPacket(ADDRESS, B.LOGIN, [0, 0, 0, 0])), 'ff0120010166554433221151010100000000000000000000000000004543ff03');
  const p = bytes('ff02200501000001fa7885033a3510400001030001c7cfff0100020576c3ff03'), r = B.decode(p);
  assert.deepEqual([r.fn, r.text, r.unit, r.value, r.flags, B.meterClock(p).text], ['DC V', '-1.2345', 'V', -1.2345, ['AUTO'], '2026-09-26 14:05:30.250']);
});

test('every dial position, scaled as a real BM788BT sends it', () => {
  const cases = [
    [{main: 0x02, sub: 1, count: 12345}, 'LoZ DC V: 1.2345 V'],
    [{main: 0x02, sub: 3, count: 1, point: 0, f0: 4}, 'AutoCheck: Auto V'],
    [{main: 0x03, sub: 0, count: 23012, point: 3}, 'AC V: 230.12 V'],
    [{main: 0x03, sub: 2, count: 50000}, 'DC+AC V: 5.0000 V'],
    [{main: 0x17, sub: 1, count: 12345, point: 3}, 'VFD AC V: 123.45 V'],
    [{main: 0x17, sub: 0, count: 50001, point: 2, unit: 8}, 'VFD Hz: 50.001 Hz'],
    [{main: 0x04, sub: 1, count: -12345, point: 3, exp: -3, f1: 0x40}, 'DC mV: -123.45 mV'],
    [{main: 0x05, sub: 1, count: 4567, point: 3, exp: -6, unit: 3}, 'DC µA: 45.67 µA'],
    [{main: 0x06, sub: 1, count: 12345, point: 2, exp: -3, unit: 3}, 'DC mA: 12.345 mA'],
    [{main: 0x06, sub: 8, count: -2500, point: 2, unit: 0x0A, digits: 4, f1: 0x40}, '% 4~20mA: -25.00 %'],
    [{main: 0x07, sub: 0, count: 12345, unit: 3}, 'AC A: 1.2345 A'],
    [{main: 0x0C, sub: 0, count: 417, point: 3, unit: 0x14, digits: 4}, 'Temp T1: 41.7 °C'],
    [{main: 0x0C, sub: 2, count: -21, point: 3, unit: 0x15, digits: 4, f1: 0x40}, 'Temp T1-T2: -2.1 °F'],
    [{main: 0x0D, sub: 0, count: 95000, point: 3, unit: 4}, 'Resistance: 950.00 Ω'],
    [{main: 0x0D, sub: 0, count: 12345, point: 2, exp: 6, unit: 4}, 'Resistance: 12.345 MΩ'],
    [{main: 0x0E, sub: 0, count: 1234, point: 2, exp: -9, unit: 6, digits: 4}, 'Capacitance: 12.34 nF'],
    [{main: 0x11, sub: 0, count: 1234, point: 2, exp: -9, unit: 5, digits: 4}, 'Conductance: 12.34 nS'],
    [{main: 0x12, sub: 0, count: 4998, point: 2, unit: 0x0A, digits: 4}, 'Duty cycle: 49.98 %'],
    [{main: 0x23, sub: 0, count: 50010, point: 2, unit: 8}, 'Line Hz: 50.010 Hz'],
    [{main: 0x23, sub: 0, count: 15785, point: 1, exp: 3, unit: 8}, 'Line Hz: 1.5785 kHz'],
    [{main: 0x06, sub: 1, count: 65, point: 3, exp: -3, unit: 3, digits: 4, f0: 0x80, f1: 8}, 'DC mA: 6.5 mA'],
    [{main: 0x06, sub: 1, count: -59, point: 3, exp: -3, unit: 3, digits: 4, f0: 0x80, f1: 0x44}, 'DC mA: -5.9 mA'],
    [{main: 0x22, sub: 1, count: 0x0A, point: 0, unit: 0, f0: 4}, 'EF-Hi: EF-H'],
    [{main: 0x22, sub: 0, count: 5, point: 0, unit: 0, f0: 4}, 'EF-Lo: ---'],
    [{main: 0x00, sub: 0, count: 2, point: 0, unit: 0, f0: 4}, 'Wrong input jack: InEr'],
    [{main: 0x7E, sub: 9, count: 5, point: 0, unit: 0x33}, 'Function 126/9: 5 unit 51'],
  ];
  for (const [fields, expected] of cases) assert.equal(shows(fields), expected);
});

test("every function in Brymen's table has a name of its own", () => {
  const table = {2: [0, 1, 3], 3: [0, 1, 2, 3], 0x17: [0, 1], 4: [0, 1, 2], 5: [0, 1, 2, 3], 6: [0, 1, 2, 3, 8], 7: [0, 1, 2, 3], 0x0C: [0, 1, 2],
    0x0D: [0], 0x0E: [0], 0x0F: [0], 0x10: [0], 0x11: [0], 0x12: [0], 0x13: [0], 0x22: [0, 1], 0x23: [0]};
  const names = Object.entries(table).flatMap(([main, subs]) => subs.map(sub => B.decode(reading({main: +main, sub})).fn));
  assert.equal(new Set(names).size, 38); assert.deepEqual(names.filter(name => name.startsWith('Function')), []);
});

test('overload, minus zero and values in base units', () => {
  assert.equal(shows({main: 0x0D, sub: 0, count: 0x0101D0, exp: 6, unit: 4, f1: 0x20}), 'Resistance: OL MΩ');
  assert.equal(shows({count: -1, f1: 0x60}), 'DC V: -OL V');
  assert.equal(shows({main: 0x0C, sub: 1, count: 0x055C, point: 0, unit: 0x14, digits: 4, f1: 0x20}), 'Temp T2: ---- °C');
  assert.equal(shows({main: 6, sub: 1, count: 0, point: 2, exp: -3, unit: 3, f1: 0x40}), 'DC mA: -0.000 mA');
  assert.ok(Number.isNaN(B.decode(reading({f1: 0x20})).value) && B.decode(reading({f1: 0x20})).shown === null);
  const ohms = B.decode(reading({main: 0x0D, sub: 0, count: 95000, point: 3, unit: 4})), kilo = B.decode(reading({main: 0x0D, sub: 0, count: 10500, point: 1, exp: 3, unit: 4}));
  assert.deepEqual([ohms.value, kilo.value, ohms.room, kilo.room], [950, 1050, 1000, 10000]);
});

test('flags, held readings and what belongs on one chart', () => {
  assert.deepEqual(B.decode(reading({f0: 0xF8, f1: 0x1E, f2: 1})).flags, ['AUTO', 'HOLD', 'AUTO-HOLD', 'REL', 'CREST', 'REC', 'MAX', 'MIN', 'AVG', 'LOW-BATTERY']);
  const held = (f0, f1) => B.decode(reading({f0, f1})).held;
  assert.deepEqual([held(0, 0), held(0x20, 0), held(0, 0x1E), held(0, 0x18), held(0, 0x12), held(0x80, 0x08)], [false, true, false, true, true, false]);
  assert.equal(B.decode(reading({f0: 0x40})).quantity, 'DC V relative');
  const volts = reading({count: 1}), same = o => B.sameQuantity(volts, reading(o));
  assert.deepEqual([same({count: 9, point: 3, exp: -3}), same({f0: 0x20}), same({f0: 0x40}), same({f0: 0x80}), same({sub: 0})], [true, true, false, false, false]);
  assert.ok(B.isWarning(reading({main: 0, sub: 0, unit: 0})) && !B.isWarning(volts));
});

test('low battery comes from the info packet', () => {
  const info = bytes(frames[0].hex).slice(0, 24); info[12] = 2; B.seal(info);
  assert.ok(B.batteryLow(info));
});

test('the stream survives being split, joined and damaged', () => {
  const frame = bytes(frames[0].hex + '00'.repeat(96)), count = chunks => { const s = new B.Packets(); return chunks.flatMap(c => s.push(c)).filter(B.isReading).length; };
  for (const size of [1, 3, 7, 20, 23, 25, 51, 151]) {
    const chunks = [];
    for (const from of [0, 1]) for (let i = 0; i < frame.length; i += size) chunks.push(frame.slice(i, i + size));
    assert.equal(count(chunks), 2, `pieces of ${size}`);
  }
  assert.equal(count([Uint8Array.from([...frame, ...frame])]), 2);
  assert.equal(count([Uint8Array.from([0, 0x11, 0xFF, 0, 0x42, 0xFF, 1, 0x20, ...frame])]), 1, 'garbage in front');
  const damaged = frame.slice(); damaged[45] ^= 1;
  assert.equal(count([damaged, frame]), 1, 'a wrong checksum is dropped and the next reading still counts');
});

test('answers to commands', () => {
  const answer = (code, args) => { const p = new Uint8Array(32); p.set([0xFF, 1, 0x20, 2, 1, ...ADDRESS, code & 255, code >> 8, 1, ...args]); return B.parseReply(B.seal(p)); };
  const reply = answer(B.GET_ADDRESS, ADDRESS);
  assert.ok(reply.ok); assert.equal(reply.to, B.GET_ADDRESS); assert.deepEqual([...reply.address], ADDRESS);
  assert.deepEqual(answer(0x8001, [0x51, 1, 3, 0]), {to: B.LOGIN, ok: false, error: 3, reason: 'wrong code'});
  assert.deepEqual(answer(0x8001, [0x10, 0, 0, 0]), {to: B.SET_CLOCK, ok: false, error: 0, reason: 'checksum error'});
  assert.deepEqual(answer(0x8000, [4, 0]), {to: B.GET_FIRMWARE, ok: false, error: null, reason: 'command not accepted'}, 'sent before login');
  assert.equal(B.parseReply(new Uint8Array(32)), null);
  assert.equal(B.parseReply(B.commandPacket(ADDRESS, B.LOGIN)), null, 'our own command is not an answer');
});

test('login and clock arguments', () => {
  assert.deepEqual(B.loginOrders('0000'), [[0, 0, 0, 0]]);
  assert.deepEqual(B.loginOrders('1234'), [[4, 3, 2, 1], [1, 2, 3, 4]]);
  assert.deepEqual(B.clockArgs(new Date(2026, 11, 25, 18, 29, 57)), [57, 29, 18, 25, 5, 12, 26]);
  assert.equal(B.clockArgs(new Date(2026, 11, 27))[4], 7, 'Sunday is 7');
});
