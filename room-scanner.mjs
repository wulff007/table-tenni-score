import jsQR from './vendor/jsqr.mjs';
import { parseInvitation } from './room-client.mjs';

export function createRoomScanner({ video, onRead, onError, onHint }) {
  let generation = 0;
  let stream = null;
  let timer = null;

  function stop() {
    generation++;
    clearTimeout(timer);
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    video.pause();
    video.srcObject = null;
  }

  async function start() {
    stop();
    const current = generation;
    if (!navigator.mediaDevices?.getUserMedia) {
      onError('Камера недоступна. Откройте приложение по HTTPS или вставьте ссылку на матч.');
      return;
    }
    try {
      const camera = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      if (current !== generation) {
        camera.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = camera;
      video.srcObject = stream;
      await video.play();
      if (current !== generation) return;
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('CANVAS_UNAVAILABLE');
      function scan() {
        if (current !== generation) return;
        try {
          if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
            const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
            canvas.width = Math.round(video.videoWidth * scale);
            canvas.height = Math.round(video.videoHeight * scale);
            context.drawImage(video, 0, 0, canvas.width, canvas.height);
            const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
            const code = jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: 'dontInvert' });
            if (code && parseInvitation(code.data)) {
              stop();
              onRead(code.data);
              return;
            }
            onHint(code ? 'Это не QR общего матча. Наведите камеру на код с первого телефона.' : 'Наведите камеру на QR с первого телефона.');
          }
          timer = setTimeout(scan, 180);
        } catch {
          stop();
          onError('Не удалось прочитать изображение с камеры. Попробуйте ещё раз или вставьте ссылку.');
        }
      }
      scan();
    } catch (error) {
      if (current !== generation) return;
      stop();
      const message = error.name === 'NotAllowedError'
        ? 'Разрешите доступ к камере в настройках браузера или вставьте ссылку на матч.'
        : error.name === 'NotFoundError'
          ? 'Камера не найдена. Вставьте ссылку на матч.'
          : 'Не удалось включить камеру. Закройте другие приложения с камерой и попробуйте ещё раз.';
      onError(message);
    }
  }

  return { start, stop };
}
