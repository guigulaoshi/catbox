// 手机收音优先蓝牙耳机（web/headset.js、shell.js 的 catboxHeadset）：App 里由外壳切线路，用完切回来；手机浏览器里认设备名；电脑上、指定了麦克风的不动
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';
const UA = { android: 'Mozilla/5.0 (Linux; Android 16; Phone) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36', iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605 Version/19 Mobile Safari/604', mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140 Safari/537.36' };

// 假的麦克风：labels 是接着的设备，第一个是系统默认的；记下每次开的是哪个、停了没有
async function open(t, ua, labels, { fail = '' } = {}) {
  const ctx = await browser.newContext({ userAgent: ua }), page = await ctx.newPage(); t.after(() => ctx.close());
  await page.goto('about:blank');
  await page.evaluate(([names, bad]) => {
    window.opened = [];
    const devices = names.map((label, i) => ({ kind: 'audioinput', deviceId: `d${i}`, label }));
    Object.defineProperty(navigator, 'mediaDevices', { value: {
      enumerateDevices: async () => devices,
      getUserMedia: async ({ audio }) => {
        const d = audio.deviceId ? devices.find(x => x.deviceId === audio.deviceId.exact) : devices[0];
        if (!d || d.label === bad) throw Object.assign(new Error('x'), { name: 'NotReadableError' });
        const e = new EventTarget(), one = Object.assign(e, { label: d.label, readyState: 'live', getSettings: () => ({ deviceId: d.deviceId }), stop() { e.readyState = 'ended'; } });
        window.opened.push(one);
        return { getTracks: () => [one], getAudioTracks: () => [one] };
      },
    } });
  }, [labels, fail]);
  await page.addScriptTag({ content: await readFile(path.join(plat, 'web', 'headset.js'), 'utf8') });
  const listen = (audio = {}) => page.evaluate(async a => { const s = window.last = await window.catboxListen(a); return { headset: s.headset || '', on: s.getAudioTracks()[0].label, live: window.opened.filter(x => x.readyState === 'live').length }; }, audio);
  return { page, listen };
}

test('手机浏览器：连着蓝牙耳机就换过去、原来那路关掉；没连、打不开、插线的不算；电脑上和指定了麦克风的照原样', { skip }, async t => {
  const go = async (...a) => (await open(t, ...a)).listen();
  assert.deepEqual(await go(UA.android, ['Speakerphone', 'Headset earpiece', 'Bluetooth headset']), { headset: 'Bluetooth headset', on: 'Bluetooth headset', live: 1 });
  assert.deepEqual(await go(UA.android, ['Speakerphone', 'Headset earpiece']), { headset: '', on: 'Speakerphone', live: 1 });
  assert.deepEqual(await go(UA.android, ['Speakerphone', 'Bluetooth headset'], { fail: 'Bluetooth headset' }), { headset: '', on: 'Speakerphone', live: 1 });
  assert.deepEqual(await go(UA.iphone, ['iPhone 麦克风', '示例的 AirPods']), { headset: '示例的 AirPods', on: '示例的 AirPods', live: 1 });
  assert.deepEqual(await go(UA.iphone, ['iPhone Microphone', 'Headset Microphone']), { headset: '', on: 'iPhone Microphone', live: 1 });
  assert.deepEqual(await go(UA.mac, ['Built-in', 'Bluetooth headset']), { headset: '', on: 'Built-in', live: 1 });
  const { listen } = await open(t, UA.android, ['Speakerphone', 'Bluetooth headset']); assert.equal((await listen({ deviceId: { exact: 'd0' } })).on, 'Speakerphone');
});

test('App 里：先切到耳机再开麦克风，音轨停了切回来；两处同时录的后停的才切；没有耳机照常开；开麦克风失败也切回来', { skip }, async t => {
  const { page, listen } = await open(t, UA.android, ['Speakerphone']);
  // 外壳那段原样拿来跑，桥是假的
  const shell = await readFile(path.join(plat, 'web', 'shell.js'), 'utf8'), from = shell.indexOf('const headsetHolds'), code = shell.slice(from, shell.indexOf('window.catboxMic = async', from));
  await page.evaluate(src => {
    window.log = []; window.found = { name: '示例耳机' };
    const nativeHas = m => m === 'mic.headset', androidBridge = () => ({}), nativeSync = (m, p) => { window.log.push(`${m} ${p.on}`); }, nativeCall = async (m, p) => { window.log.push(`${m} ${p.on}`); return window.found; };
    new Function('nativeHas', 'androidBridge', 'nativeSync', 'nativeCall', src)(nativeHas, androidBridge, nativeSync, nativeCall);
  }, code);
  const log = () => page.evaluate(() => window.log.splice(0));
  assert.deepEqual(await listen(), { headset: '示例耳机', on: 'Speakerphone', live: 1 }); assert.deepEqual(await log(), ['mic.headset true']);
  await page.evaluate(() => { window.first = window.last; }); await listen(); assert.deepEqual(await log(), []);
  await page.evaluate(() => window.first.getTracks()[0].stop()); assert.deepEqual(await log(), [], '还有一处在录');
  await page.evaluate(() => { const [x] = window.last.getTracks(); x.stop(); x.stop(); }); assert.deepEqual(await log(), ['mic.headset false']);
  await page.evaluate(() => { window.found = null; }); assert.deepEqual(await listen(), { headset: '', on: 'Speakerphone', live: 1 }); assert.deepEqual(await log(), ['mic.headset true', 'mic.headset false']);
  await page.evaluate(() => { window.found = { name: '' }; navigator.mediaDevices.getUserMedia = async () => { throw new Error('x'); }; });
  await assert.rejects(listen()); assert.deepEqual(await log(), ['mic.headset true', 'mic.headset false'], '没开成也切回来');
});

test('App 里：正在切耳机时那一页重载了，马上切回手机；别的页接着要照样能切', { skip }, async t => {
  const { page } = await open(t, UA.android, ['Speakerphone']);
  const shell = await readFile(path.join(plat, 'web', 'shell.js'), 'utf8'), from = shell.indexOf('const headsetHolds'), code = shell.slice(from, shell.indexOf('window.catboxMic = async', from));
  await page.evaluate(src => {
    window.log = []; const say = (m, p) => { window.log.push(p.on); };
    new Function('nativeHas', 'androidBridge', 'nativeSync', 'nativeCall', src)(m => m === 'mic.headset', () => ({}), say, (m, p) => { say(m, p); return new Promise(r => { window.ready = () => r({ name: '示例耳机' }); }); });
  }, code);
  const seen = await page.evaluate(async () => {
    const f = document.createElement('iframe'); f.srcdoc = 'x'; const loaded = () => new Promise(r => f.addEventListener('load', r, { once: true }));
    let done = loaded(); document.body.append(f); await done;
    const early = window.catboxHeadset(f.contentWindow);
    done = loaded(); f.srcdoc = 'y'; await done;
    const out = [window.log.splice(0)]; window.ready(); out.push(await early, window.log.splice(0));
    const again = window.catboxHeadset(f.contentWindow); window.ready(); const held = await again;
    out.push(held.name, window.log.splice(0));
    done = loaded(); f.srcdoc = 'z'; await done; out.push(window.log.splice(0)); held.release(); out.push(window.log.splice(0));
    return out;
  });
  assert.deepEqual(seen, [[true, false], null, [], '示例耳机', [true], [false], []]);
});

// 外壳里管耳机的那段，桥是假的：has 是这版 App 会的，native 不给就是不在 App 里
async function shellPart() {
  const s = await readFile(path.join(plat, 'web', 'shell.js'), 'utf8'), from = s.indexOf('const headsetHolds');
  return s.slice(from, s.indexOf('window.catboxMic = async', from));
}
async function withShell(page, { has = [], inApp = true, found = null, bad = false } = {}) {
  await page.evaluate(([src, h, app, f, b]) => {
    window.log = []; const call = async (m, p) => { window.log.push(m); if (b) throw new Error('x'); return f && m in f ? f[m] : m === 'mic.list' || m === 'mic.now' ? null : f; };
    new Function('nativeHas', 'androidBridge', 'nativeSync', 'nativeCall', src)(m => h.includes(m), () => (app ? {} : null), m => { window.log.push(m); }, call);
  }, [await shellPart(), has, inApp, found, bad]);
}

test('不录也说得出连着哪个耳机：新 App 只看不切；老 App、出错说不准；手机浏览器认设备名、没权限说不准；电脑上不管', { skip }, async t => {
  const ask = async (ua, labels, shell) => { const { page } = await open(t, ua, labels); if (shell) await withShell(page, shell); return [await page.evaluate(() => window.catboxHeadsetName()), shell ? await page.evaluate(() => window.log) : [], await page.evaluate(() => window.opened.length)]; };
  const now = ['mic.headset', 'mic.peek'];
  assert.deepEqual(await ask(UA.android, ['Speakerphone'], { has: now, found: { name: '示例耳机' } }), ['示例耳机', ['mic.peek'], 0]);
  assert.deepEqual(await ask(UA.android, ['Speakerphone'], { has: now, found: { name: '' } }), ['Bluetooth', ['mic.peek'], 0]);
  assert.deepEqual(await ask(UA.android, ['Speakerphone'], { has: now }), ['', ['mic.peek'], 0]);
  assert.deepEqual(await ask(UA.android, ['Speakerphone'], { has: now, bad: true }), [null, ['mic.peek'], 0]);
  assert.deepEqual(await ask(UA.android, ['Speakerphone'], { has: ['mic.headset'], found: { name: 'x' } }), [null, [], 0], '老 App：不去碰线路');
  const { page: old } = await open(t, UA.android, ['Speakerphone', 'Bluetooth headset']); assert.equal(await old.evaluate(() => { window.catboxHeadset = async () => null; return window.catboxHeadsetName(); }), null, '外壳还是旧的那版');
  assert.deepEqual(await ask(UA.android, ['Speakerphone', 'Bluetooth headset'], { inApp: false }), ['Bluetooth headset', [], 0]);
  assert.deepEqual(await ask(UA.iphone, ['iPhone 麦克风', '示例的 AirPods']), ['示例的 AirPods', [], 0]);
  assert.deepEqual(await ask(UA.android, ['Speakerphone']), ['', [], 0]);
  assert.deepEqual(await ask(UA.android, ['', '']), [null, [], 0]);
  assert.deepEqual(await ask(UA.mac, ['Built-in', 'Bluetooth headset']), [null, [], 0]);
});

test('手机浏览器里打开猫窝（外壳在、不是 App）：照样换到蓝牙耳机，不去叫 App 的桥', { skip }, async t => {
  const { page, listen } = await open(t, UA.android, ['Speakerphone', 'Bluetooth headset']); await withShell(page, { inApp: false });
  assert.deepEqual(await listen(), { headset: 'Bluetooth headset', on: 'Bluetooth headset', live: 1 }); assert.deepEqual(await page.evaluate(() => window.log), []);
});

test('安卓那头：只看的不碰线路，能力清单里有', async () => {
  const dir = path.join(plat, 'android', 'src', 'local', 'catbox', 'workbench'), [head, main] = await Promise.all(['Headset.java', 'MainActivity.java'].map(f => readFile(path.join(dir, f), 'utf8')));
  const body = name => { const i = head.indexOf(name); return head.slice(i, head.indexOf('\n  }\n', i)); };
  for (const part of [body('AudioDeviceInfo find()'), body('String peek()')]) { assert.ok(part.length > 60); assert.doesNotMatch(part, /setCommunicationDevice|clearCommunicationDevice|Sco\(|ScoOn|held/); }
  assert.match(main, /"mic\.peek", /); assert.match(main, /case "mic\.peek": \{[\s\S]{0,400}headset\.peek\(\)/);
});

test('插着的 USB 麦克风：App 里列得出、说得出真在用哪个；插着时不去切蓝牙耳机、关掉回声消除；老 App、出错、不在 App 里都是 null', { skip }, async t => {
  const all = ['mic.headset', 'mic.peek', 'mic.list', 'mic.now'], own = { kind: 'own', name: '' }, usb = { kind: 'wire', name: '示例接收器' }, blue = { kind: 'blue', name: '示例耳机' };
  const look = async (shell) => { const { page, listen } = await open(t, UA.android, ['Speakerphone']); if (shell) await withShell(page, shell); return { page, listen, got: await page.evaluate(async () => [await window.catboxMics(), await window.catboxMicNow()]) }; };
  const on = await look({ has: all, found: { 'mic.list': [own, blue, usb], 'mic.now': usb } });
  assert.deepEqual(on.got, [[own, blue, usb], usb]);
  await on.page.evaluate(() => { window.log.length = 0; const g = navigator.mediaDevices.getUserMedia; navigator.mediaDevices.getUserMedia = x => { window.asked = x.audio; return g(x); }; });
  assert.equal((await on.listen({ echoCancellation: true })).headset, ''); assert.deepEqual(await on.page.evaluate(() => [window.log, window.asked.echoCancellation]), [['mic.list'], false]);
  const no = await look({ has: all, found: { 'mic.list': [own, blue], 'mic.now': own, 'mic.headset': { name: '示例耳机' } } });
  assert.equal((await no.listen()).headset, '示例耳机', '没插着照旧用蓝牙耳机');
  assert.deepEqual((await look({ has: ['mic.headset', 'mic.peek'] })).got, [null, null]);
  assert.deepEqual((await look({ has: all, bad: true })).got, [null, null]);
  assert.deepEqual((await look({ has: all, inApp: false })).got, [null, null]); assert.deepEqual((await look()).got, [null, null]);
  const web = await open(t, UA.android, ['USB audio', 'Bluetooth headset']); assert.deepEqual(await web.listen(), { headset: '', on: 'USB audio', live: 1 }, '手机浏览器里插着的也不抢');
});

test('安卓那头：看麦克风的只看不切线路，分得清自带、蓝牙、插线，别的不列', async () => {
  const dir = path.join(plat, 'android', 'src', 'local', 'catbox', 'workbench'), [mics, main] = await Promise.all(['Mics.java', 'MainActivity.java'].map(f => readFile(path.join(dir, f), 'utf8')));
  assert.doesNotMatch(mics, /setCommunicationDevice|clearCommunicationDevice|BluetoothSco|setMode|requestAudioFocus/);
  for (const x of ['GET_DEVICES_INPUTS', 'TYPE_USB_DEVICE', 'TYPE_USB_HEADSET', 'TYPE_USB_ACCESSORY', 'TYPE_WIRED_HEADSET', 'TYPE_BUILTIN_MIC', 'isClientSilenced']) assert.ok(mics.includes(x), x);
  assert.match(main, /"mic\.list", "mic\.now", /);
});
