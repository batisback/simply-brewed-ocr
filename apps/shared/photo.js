// Photo preparation shared by the staff app and the admin sample upload:
// fix orientation, resize to ~2000px JPEG, run the free on-device quality checks.
import { assessImage } from '../../src/lib/quality.js';

export async function preparePhoto(file, q) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, (q?.maxUploadEdgePx ?? 2000) / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const dataUrl = c.toDataURL('image/jpeg', q?.jpegQuality ?? 0.88);
  let quality = null;
  if (q) {
    const s2 = Math.min(1, 1000 / Math.max(c.width, c.height));
    const a = document.createElement('canvas');
    a.width = Math.round(c.width * s2);
    a.height = Math.round(c.height * s2);
    const actx = a.getContext('2d', { willReadFrequently: true });
    actx.drawImage(c, 0, 0, a.width, a.height);
    quality = assessImage(actx.getImageData(0, 0, a.width, a.height).data, a.width, a.height, { width: bmp.width, height: bmp.height }, q);
  }
  return { base64: dataUrl.split(',')[1], url: dataUrl, quality };
}
