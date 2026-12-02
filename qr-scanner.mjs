import { textValue } from './model.mjs';

export function isPhoneDevice(device = globalThis.navigator) {
  const userAgent = device?.userAgent || '';
  if (/iPad|Tablet|PlayBook/i.test(userAgent)) return false;
  return /iPhone|iPod|Android.*Mobile|Windows Phone/i.test(userAgent) || device?.userAgentData?.mobile === true;
}
export function qrBarcodeValue(value) { return textValue(value, '批次货物条码', 100, true); }
export function qrCameraMessage(error) {
  if (['NotAllowedError', 'SecurityError'].includes(error?.name)) return '相机权限未开启。请在手机浏览器中允许相机，或使用下方拍照／选图识别。';
  if (['NotFoundError', 'DevicesNotFoundError'].includes(error?.name)) return '没有找到可用相机，可使用下方拍照／选图识别。';
  if (['NotReadableError', 'TrackStartError'].includes(error?.name)) return '相机可能正被其他应用使用，请关闭后重试，或拍照／选图识别。';
  return '暂时无法启动相机，请重试，或使用下方拍照／选图识别。';
}
export class MobileQrScanner {
  constructor(dialog, onResult) {
    this.dialog = dialog; this.onResult = onResult; this.active = false; this.session = 0; this.camera = 0; this.photo = 0; this.frame = null; this.stream = null; this.photoJob = null;
    dialog.innerHTML = `<div class="modal qr-modal"><div class="modal-top"><h2 id="qrTitle">扫描二维码</h2><button type="button" class="close" id="qrClose" aria-label="关闭二维码扫描">×</button></div><p class="hint">对准本批货物的二维码，识别后填入条码框；再选择门店和箱数。</p><div class="qr-view"><video id="qrVideo" autoplay muted playsinline aria-label="二维码相机预览"></video><div class="qr-guide" aria-hidden="true"></div></div><p id="qrStatus" class="qr-status" role="status" aria-live="polite"></p><div class="qr-tools"><button type="button" class="button secondary" id="qrRetry">重新开启相机</button><label class="button secondary qr-photo-label" for="qrPhotoInput">拍照／选图识别<input id="qrPhotoInput" class="qr-photo-input" type="file" accept="image/*"></label></div><p class="hint">图片只在本机识别，不会上传或保存为收货附件。</p><canvas id="qrCanvas" hidden></canvas></div>`;
    const get = id => dialog.querySelector(`#${id}`);
    this.video = get('qrVideo'); this.canvas = get('qrCanvas'); this.status = get('qrStatus'); this.retry = get('qrRetry'); this.photoInput = get('qrPhotoInput');
    get('qrClose').addEventListener('click', () => this.close());
    this.retry.addEventListener('click', () => { void this.startCamera(); });
    this.photoInput.addEventListener('change', () => { const file = this.photoInput.files?.[0]; this.photoInput.value = ''; if (file) void this.readPhoto(file); });
    dialog.addEventListener('cancel', event => { event.preventDefault(); this.close(); });
    dialog.addEventListener('close', () => { if (!dialog.open && this.active) this.close(); });
  }
  setStatus(message, failed = false) { this.status.textContent = message; this.status.dataset.error = String(failed); }
  open() {
    if (!isPhoneDevice()) return false;
    if (this.active) return true;
    this.active = true; this.session++; this.photoInput.disabled = false;
    this.dialog.showModal(); void this.startCamera(); return true;
  }
  stopCamera() {
    this.camera++;
    if (this.frame !== null) cancelAnimationFrame(this.frame); this.frame = null;
    for (const track of this.stream?.getTracks() || []) track.stop(); this.stream = null;
    this.video.pause(); this.video.srcObject = null;
  }
  pause() {
    if (!this.active) return;
    this.stopCamera(); this.retry.disabled = false;
    if (!this.photoJob) this.setStatus('相机已暂停，返回后可重新开启，或拍照／选图识别。');
  }
  close() {
    this.active = false; this.session++; this.photo++; this.stopCamera();
    this.photoJob?.cancel(); this.photoJob = null; this.photoInput.disabled = false;
    if (this.dialog.open) this.dialog.close();
  }
  validCamera(session, camera) { return this.active && this.dialog.open && this.session === session && this.camera === camera && !document.hidden; }
  async startCamera() {
    if (!this.active || this.photoJob) return;
    this.stopCamera(); const session = this.session, camera = this.camera;
    this.retry.disabled = true;
    if (typeof globalThis.jsQR !== 'function') { this.setStatus('二维码识别组件未能加载，请重新打开完整网页包。', true); this.retry.disabled = false; return; }
    if (!globalThis.isSecureContext || !navigator.mediaDevices?.getUserMedia) { this.setStatus('当前打开方式不支持实时相机，请使用下方拍照／选图识别。', true); this.retry.disabled = true; return; }
    this.setStatus('正在请求相机权限，请允许使用后置相机…');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
      if (!this.validCamera(session, camera)) { for (const track of stream.getTracks()) track.stop(); return; }
      this.stream = stream; this.video.srcObject = stream; await this.video.play();
      if (!this.validCamera(session, camera)) return;
      this.setStatus('请将二维码放入画面中，保持手机稳定。'); this.lastFrame = -Infinity; this.lastInvalid = '';
      const tick = time => {
        if (!this.validCamera(session, camera)) return;
        if (time - this.lastFrame >= 160 && this.video.readyState >= 2 && this.video.videoWidth) {
          this.lastFrame = time;
          try {
            const value = this.decode(this.video, this.video.videoWidth, this.video.videoHeight, 720);
            if (value !== null) { this.complete(value); return; }
          } catch (error) { if (error.message !== this.lastInvalid) { this.lastInvalid = error.message; this.setStatus(error.message, true); } }
        }
        this.frame = requestAnimationFrame(tick);
      };
      this.frame = requestAnimationFrame(tick);
    } catch (error) {
      if (!this.active || this.session !== session || this.camera !== camera) return;
      this.stopCamera(); this.retry.disabled = false; this.setStatus(qrCameraMessage(error), true);
    }
  }
  decode(image, width, height, maximum) {
    const ratio = Math.min(1, maximum / Math.max(width, height));
    this.canvas.width = Math.max(1, Math.round(width * ratio)); this.canvas.height = Math.max(1, Math.round(height * ratio));
    const drawing = this.canvas.getContext('2d', { willReadFrequently: true });
    if (!drawing) throw new Error('当前浏览器无法识别图片，请换用手机浏览器重试。');
    drawing.drawImage(image, 0, 0, this.canvas.width, this.canvas.height);
    const pixels = drawing.getImageData(0, 0, this.canvas.width, this.canvas.height);
    const found = globalThis.jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: 'attemptBoth' });
    return found ? qrBarcodeValue(found.data) : null;
  }
  complete(value) {
    if (!this.active) return;
    const result = qrBarcodeValue(value); this.close(); this.onResult(result);
  }
  async readPhoto(file) {
    if (!this.active || this.photoJob) return;
    if (!file.size || file.size > 10 * 1024 * 1024) { this.setStatus('请选择大于 0 且不超过 10 MB 的二维码图片。', true); return; }
    if (typeof globalThis.jsQR !== 'function') { this.setStatus('二维码识别组件未能加载，请重新打开完整网页包。', true); return; }
    this.stopCamera(); this.retry.disabled = false;
    const session = this.session, photo = ++this.photo, image = new Image(), url = URL.createObjectURL(file);
    let abort;
    const job = { cancel: () => abort?.() }; this.photoJob = job; this.photoInput.disabled = true; this.retry.disabled = true;
    this.setStatus('正在本机识别图片中的二维码…');
    try {
      await new Promise((resolve, reject) => { abort = () => reject(new Error('已取消图片识别。')); image.onload = resolve; image.onerror = () => reject(new Error('无法读取这张图片，请使用手机能打开的 JPG、PNG 或 WEBP 图片。')); image.src = url; });
      if (!this.active || session !== this.session || photo !== this.photo) return;
      const result = this.decode(image, image.naturalWidth, image.naturalHeight, 1600);
      if (result === null) { this.setStatus('图片中未找到二维码，请拍清楚完整二维码后重试。', true); return; }
      this.complete(result);
    } catch (error) { if (this.active && session === this.session && photo === this.photo) this.setStatus(error.message, true); }
    finally { image.onload = image.onerror = null; URL.revokeObjectURL(url); if (this.photoJob === job) { this.photoJob = null; this.photoInput.disabled = false; this.retry.disabled = false; } }
  }
}
