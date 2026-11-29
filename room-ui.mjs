import qrcode from './vendor/qrcode.mjs';
import { createRoomScanner } from './room-scanner.mjs';
import { parseInvitation } from './room-client.mjs';

export function setupRoomUI(room, getMatch) {
  const byId = (id) => document.getElementById(id);
  const dialog = byId('online-dialog');
  let busy = false;
  function stopScanning() {
    scanner.stop();
    byId('online-camera').hidden = true;
    byId('online-scan').hidden = false;
  }
  const scanner = createRoomScanner({
    video: byId('online-video'),
    onRead: (link) => {
      stopScanning();
      byId('online-invitation').value = link;
      byId('online-scan-note').textContent = 'QR прочитан. Нажмите «Подключиться».';
      byId('online-join').focus();
    },
    onHint: (hint) => { byId('online-camera-note').textContent = hint; },
    onError: (message) => {
      stopScanning();
      byId('online-error').textContent = message;
      byId('online-error').hidden = false;
    },
  });
  byId('online-scan').addEventListener('click', () => {
    byId('online-error').hidden = true;
    byId('online-scan-note').textContent = '';
    byId('online-scan').hidden = true;
    byId('online-camera').hidden = false;
    byId('online-camera-note').textContent = 'Включаем камеру…';
    scanner.start();
  });
  byId('online-scan-stop').addEventListener('click', stopScanning);
  dialog.addEventListener('close', stopScanning);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopScanning(); });
  window.addEventListener('pagehide', stopScanning);

  function refresh() {
    byId('online-create').hidden = room.active;
    byId('online-join-section').hidden = room.active;
    byId('online-share').hidden = !room.active;
    byId('online-leave').hidden = !room.active;
    if (!room.active) return;
    byId('online-link').value = room.link;
    const qr = qrcode(0, 'M');
    qr.addData(room.link);
    qr.make();
    const image = document.createElement('img');
    image.src = qr.createDataURL(6, 24);
    image.alt = 'Ссылка на общий матч';
    byId('online-qr').replaceChildren(image);
  }

  async function run(operation) {
    if (busy) return;
    stopScanning();
    busy = true;
    byId('online-error').hidden = true;
    for (const button of dialog.querySelectorAll('button')) button.disabled = true;
    try {
      await operation();
      refresh();
    } catch (error) {
      byId('online-error').textContent = error instanceof TypeError ? 'Сервис недоступен. Проверьте интернет.' : error.message;
      byId('online-error').hidden = false;
    } finally {
      busy = false;
      for (const button of dialog.querySelectorAll('button')) button.disabled = false;
    }
  }

  byId('online-open').addEventListener('click', () => { refresh(); dialog.showModal(); });
  byId('online-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
  byId('online-create').addEventListener('click', () => run(() => room.create(getMatch())));
  byId('online-join').addEventListener('click', () => run(() => {
    const invitation = parseInvitation(byId('online-invitation').value);
    if (!invitation) throw new Error('Вставьте полную ссылку на матч.');
    room.join(invitation);
    dialog.close();
  }));
  byId('online-copy').addEventListener('click', () => run(async () => {
    try {
      await navigator.clipboard.writeText(room.link);
      byId('online-note').textContent = 'Ссылка скопирована.';
    } catch {
      byId('online-link').focus();
      byId('online-link').select();
      throw new Error('Скопируйте выделенную ссылку.');
    }
  }));
  byId('online-leave').addEventListener('click', () => {
    if (room.leave()) { refresh(); dialog.close(); }
  });

  const invitation = parseInvitation(location.href);
  if (invitation) {
    byId('online-invitation').value = location.href;
    history.replaceState(null, '', location.pathname + location.search);
    refresh();
    dialog.showModal();
  } else {
    room.restore();
  }
}
