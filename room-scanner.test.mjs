import test from 'node:test';
import assert from 'node:assert/strict';
import qrcode from './vendor/qrcode.mjs';
import jsQR from './vendor/jsqr.mjs';
globalThis.location = { hostname: 'tt.mattik.app' };
const { createRoomScanner } = await import('./room-scanner.mjs');

const link = 'https://tt.mattik.app/#room=' + 'a'.repeat(22) + '.' + 'b'.repeat(43);
function qrPixels(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const scale = 5, margin = 4, width = (qr.getModuleCount() + margin * 2) * scale;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let y = 0; y < width; y++) for (let x = 0; x < width; x++) {
    const row = Math.floor(y / scale) - margin, col = Math.floor(x / scale) - margin;
    if (row >= 0 && col >= 0 && row < qr.getModuleCount() && col < qr.getModuleCount() && qr.isDark(row, col)) {
      const offset = (y * width + x) * 4;
      data[offset] = data[offset + 1] = data[offset + 2] = 0;
    }
  }
  return { data, width, height: width };
}
function harness(t, { pixels = qrPixels(link), getUserMedia } = {}) {
  let stopped = 0;
  const camera = { getTracks: () => [{ stop: () => stopped++ }] };
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: getUserMedia || (async () => camera) } } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData: () => pixels }) }) } });
  const video = { readyState: 2, videoWidth: pixels.width, videoHeight: pixels.height, play: async () => {}, pause() {}, srcObject: null };
  const read = [], errors = [], hints = [];
  const scanner = createRoomScanner({ video, onRead: x => read.push(x), onError: x => errors.push(x), onHint: x => hints.push(x) });
  t.after(() => {
    scanner.stop();
    for (const [key, descriptor] of [['navigator', navigatorDescriptor], ['document', documentDescriptor]]) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  return { scanner, video, camera, read, errors, hints, stopped: () => stopped };
}

test('real generated room QR decodes without a native BarcodeDetector', () => {
  const pixels = qrPixels(link);
  assert.equal(jsQR(pixels.data, pixels.width, pixels.height).data, link);
});
test('scanner reads a room invitation and releases the camera before confirmation', async t => {
  const h = harness(t);
  await h.scanner.start();
  assert.deepEqual(h.read, [link]);
  assert.equal(h.stopped(), 1);
  assert.equal(h.video.srcObject, null);
  assert.deepEqual(h.errors, []);
});
test('camera granted after cancellation is immediately released', async t => {
  let grant;
  const h = harness(t, { getUserMedia: () => new Promise(resolve => { grant = resolve; }) });
  const starting = h.scanner.start();
  h.scanner.stop();
  grant(h.camera);
  await starting;
  assert.equal(h.stopped(), 1);
  assert.equal(h.video.srcObject, null);
  assert.deepEqual(h.read, []);
});
test('unrelated QR is not accepted as an invitation', async t => {
  const h = harness(t, { pixels: qrPixels('https://example.com/') });
  await h.scanner.start();
  assert.deepEqual(h.read, []);
  assert.match(h.hints[0], /не QR общего матча/);
  h.scanner.stop();
  assert.equal(h.stopped(), 1);
});
test('camera permission refusal leaves a readable error and no active camera', async t => {
  const h = harness(t, { getUserMedia: async () => { throw Object.assign(new Error(), { name: 'NotAllowedError' }); } });
  await h.scanner.start();
  assert.match(h.errors[0], /Разрешите доступ/);
  assert.equal(h.video.srcObject, null);
});
