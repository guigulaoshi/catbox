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
    const nativeHas = () => true, androidBridge = () => ({}), nativeSync = (m, p) => { window.log.push(`${m} ${p.on}`); }, nativeCall = async (m, p) => { window.log.push(`${m} ${p.on}`); return window.found; };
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
    new Function('nativeHas', 'androidBridge', 'nativeSync', 'nativeCall', src)(() => true, () => ({}), say, (m, p) => { say(m, p); return new Promise(r => { window.ready = () => r({ name: '示例耳机' }); }); });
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
