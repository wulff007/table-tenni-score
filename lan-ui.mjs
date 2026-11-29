import qrcode from './vendor/qrcode.mjs';

export function setupLanUI(room, getMatch) {
  const byId = (id) => document.getElementById(id);
  const dialog = byId('lan-dialog');
  const error = byId('lan-error');
  const output = byId('lan-output');
  const input = byId('lan-input');
  const video = byId('lan-video');
  let stream = null;
  let animation = null;
  let cameraAttempt = 0;
  let busy = false;

  function stopCamera() {
    cameraAttempt++;
    cancelAnimationFrame(animation);
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    video.srcObject = null;
    video.hidden = true;
    byId('lan-stop-camera').hidden = true;
  }

  function showError(message) {
    error.textContent = message;
    error.hidden = !message;
  }

  async function showCode(code) {
    output.value = code;
    byId('lan-code').hidden = false;
    byId('lan-qr').replaceChildren();
    try {
      const qr = qrcode(0, 'M');
      qr.addData(code);
      qr.make();
      const canvas = document.createElement('canvas');
      const cells = qr.getModuleCount();
      const scale = 5;
      canvas.width = canvas.height = (cells + 8) * scale;
      const context = canvas.getContext('2d');
      context.fillStyle = 'white';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = 'black';
      for (let row = 0; row < cells; row++) {
        for (let column = 0; column < cells; column++) {
          if (qr.isDark(row, column)) context.fillRect((column + 4) * scale, (row + 4) * scale, scale, scale);
        }
      }
      const image = document.createElement('img');
      image.src = canvas.toDataURL();
      image.alt = 'QR-код подключения к общей игре';
      byId('lan-qr').append(image);
    } catch {
      showError('Код большой для QR. Передайте его текстом.');
    }
  }

  async function run(operation) {
    if (busy) return;
    busy = true;
    dialog.setAttribute('aria-busy', 'true');
    for (const button of dialog.querySelectorAll('[data-pair-action]')) button.disabled = true;
    showError('');
    try {
      await operation();
    } catch (cause) {
      showError(cause instanceof Error ? cause.message : 'Не удалось подключиться.');
    } finally {
      busy = false;
      dialog.removeAttribute('aria-busy');
      for (const button of dialog.querySelectorAll('[data-pair-action]')) button.disabled = false;
    }
  }

  byId('lan-open').addEventListener('click', () => {
    if (!window.RTCPeerConnection || !window.CompressionStream) {
      showError('Для общей игры нужен современный браузер с WebRTC.');
    }
    dialog.showModal();
  });
  byId('lan-close').addEventListener('click', () => { if (!busy) dialog.close(); });
  dialog.addEventListener('close', stopCamera);
  dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
  byId('lan-host').addEventListener('click', () => run(async () => {
    byId('lan-step').textContent = 'Готовим приглашение…';
    const code = await room.createOffer(getMatch());
    await showCode(code);
    input.value = '';
    byId('lan-step').textContent = '1. На втором телефоне нажмите «Сканировать QR» или вставьте этот код. 2. Здесь примите его ответный QR или код.';
  }));
  byId('lan-apply').addEventListener('click', () => run(async () => {
    stopCamera();
    if (room.role === 'host') {
      await room.acceptAnswer(input.value);
      byId('lan-step').textContent = 'Ожидаем соединения. Если оно не появится, проверьте общую Wi‑Fi сеть.';
    } else {
      const code = await room.answerOffer(input.value);
      await showCode(code);
      input.value = '';
      byId('lan-step').textContent = 'Покажите ответный QR первому телефону или передайте ему этот код. Оба устройства смогут управлять счётом.';
    }
  }));
  byId('lan-copy').addEventListener('click', () => run(async () => {
    try {
      await navigator.clipboard.writeText(output.value);
      byId('lan-step').textContent = 'Код скопирован. Передайте его второму телефону.';
    } catch {
      output.focus();
      output.select();
      showError('Скопируйте выделенный код вручную.');
    }
  }));
  byId('lan-disconnect').addEventListener('click', () => {
    stopCamera();
    room.disconnect();
    byId('lan-code').hidden = true;
    output.value = '';
    input.value = '';
    byId('lan-step').textContent = 'Общая игра отключена. Текущий счёт остался на этом устройстве.';
  });

  byId('lan-scan').addEventListener('click', () => run(async () => {
    stopCamera();
    const attempt = cameraAttempt;
    await import('./vendor/jsQR.js');
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Камера недоступна. Передайте код текстом.');
    const camera = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' } } });
    if (attempt !== cameraAttempt || !dialog.open) {
      camera.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = camera;
    video.srcObject = camera;
    video.hidden = false;
    byId('lan-stop-camera').hidden = false;
    try {
      await video.play();
    } catch {
      stopCamera();
      throw new Error('Не удалось открыть камеру. Используйте текстовый код.');
    }
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    let lastFrame = 0;
    const scan = (time) => {
      if (!stream) return;
      if (video.readyState >= 2 && time - lastFrame >= 150) {
        lastFrame = time;
        const scale = Math.min(1, 960 / video.videoWidth);
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
        const found = window.jsQR(pixels.data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' });
        if (found?.data.startsWith('TT1.')) {
          input.value = found.data;
          stopCamera();
          byId('lan-step').textContent = 'Код считан. Нажмите «Принять код».';
          return;
        }
      }
      animation = requestAnimationFrame(scan);
    };
    animation = requestAnimationFrame(scan);
  }));
  byId('lan-stop-camera').addEventListener('click', stopCamera);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') stopCamera();
  });
}
