// 来源: 新增 — 图片压缩工具

export interface CompressedImage {
  dataUrl: string;
  originalWidth: number;
  originalHeight: number;
  compressedWidth: number;
  compressedHeight: number;
}

// 截图压缩：更激进的参数，减少 token 消耗
const MAX_DIMENSION = 1024;  // LLM 辨识小元素（色块、图标等）需要足够分辨率
const JPEG_QUALITY = 0.45;  // 提高一点质量配合更高分辨率

// ── 全局画质开关（高清模式） ──
// 高精度模式：不裁尺寸 + JPEG 0.95，给需要完全精度的场景（小字、精细 UI 等）。
// 开关存 localStorage，浮窗上一键切换，所有发给 LLM 的图片链路共享。
const HD_MODE_KEY = 'llm_image_hd_mode';

export function isHdImageMode(): boolean {
  try { return localStorage.getItem(HD_MODE_KEY) === '1'; } catch { return false; }
}

export function setHdImageMode(on: boolean): void {
  try { localStorage.setItem(HD_MODE_KEY, on ? '1' : '0'); } catch { /* ignore */ }
}

// 高精度模式参数：不触发尺寸裁剪 + 接近无损画质
const HD_MAX_DIMENSION = 99999;
const HD_QUALITY = 0.95;
// 单图 data URL 长度上限 ≈ 4.9MB 解码后（Anthropic 单图 5MB 硬限，留余量）
const MAX_SAFE_DATAURL_CHARS = 6_500_000;
// 超限降档阶梯：从原图逐档重压，尽量保住分辨率
const HD_FALLBACKS = [
  { maxDimension: 2560, quality: 0.85 },
  { maxDimension: 1600, quality: 0.8 },
  { maxDimension: 1024, quality: 0.75 },
];

/** 图片是否需要归一化（BMP 无法直发 API / 超过单图体积上限） */
export function needsLlmNormalization(dataUrl: string): boolean {
  return dataUrl.startsWith('data:image/bmp') || dataUrl.length > MAX_SAFE_DATAURL_CHARS;
}

/**
 * 发给 LLM 的图片统一压缩入口（按全局画质模式）：
 * - 默认模式：1024px + JPEG 0.45（省 token）
 * - 高精度模式：不裁尺寸 + JPEG 0.95，超过体积上限时逐档降档
 * 降档一律从原图重压，保证返回的 originalWidth/Height 始终是真实原图尺寸（坐标换算依赖）。
 */
export async function compressImageForLlm(source: string): Promise<CompressedImage> {
  const hd = isHdImageMode();
  const first = await compressImage(source, hd ? HD_MAX_DIMENSION : MAX_DIMENSION, hd ? HD_QUALITY : JPEG_QUALITY);
  if (!hd || first.dataUrl.length <= MAX_SAFE_DATAURL_CHARS) return first;

  console.warn(`[compressImage] HD image over size limit (${first.dataUrl.length} chars), falling back...`);
  let last = first;
  for (const step of HD_FALLBACKS) {
    // 从原图重压（而非上一档结果），originalWidth/Height 保持真实原图尺寸
    last = await compressImage(source, step.maxDimension, step.quality);
    if (last.dataUrl.length <= MAX_SAFE_DATAURL_CHARS) return last;
  }
  return last;
}

/**
 * Compress an image (from data URL or base64) by resizing and converting to JPEG.
 * Returns the compressed data URL and original dimensions.
 * In non-browser environments (Node.js), returns the original without compression.
 */
export function compressImage(
  source: string,
  maxDimension = MAX_DIMENSION,
  quality = JPEG_QUALITY,
): Promise<CompressedImage> {
  console.log('[compressImage] Called with:', {
    sourcePrefix: source.substring(0, 50),
    sourceLength: source.length,
    startsWithData: source.startsWith('data:'),
    startsWithBmp: source.startsWith('data:image/bmp'),
    maxDimension,
    quality,
  });

  return new Promise((resolve, reject) => {
    // Node.js / non-browser: pass through without compression
    if (typeof Image === 'undefined') {
      console.log('[compressImage] Node.js environment, passing through');
      const dataUrl = source.startsWith('data:')
        ? source
        : `data:image/png;base64,${source}`;
      return resolve({ dataUrl, originalWidth: 0, originalHeight: 0, compressedWidth: 0, compressedHeight: 0 });
    }

    // BMP 格式浏览器不支持 <img> 加载，交给 Rust compress_to_jpeg 处理
    if (source.startsWith('data:image/bmp')) {
      console.log('[compressImage] BMP format detected, using Rust compress_to_jpeg');
      import('@tauri-apps/api/core').then(({ invoke }) =>
        invoke<{ data_url: string; original_width: number; original_height: number; compressed_width: number; compressed_height: number }>('compress_to_jpeg', {
          imageBmp: source,
          maxDimension,
          quality: Math.round(quality * 100),
        })
      ).then(r => {
        console.log('[compressImage] Rust compress_to_jpeg success:', {
          dataUrlLength: r.data_url?.length,
          originalWidth: r.original_width,
          originalHeight: r.original_height,
        });
        resolve({ dataUrl: r.data_url, originalWidth: r.original_width, originalHeight: r.original_height, compressedWidth: r.compressed_width, compressedHeight: r.compressed_height });
      }).catch(reject);
      return;
    }

    console.log('[compressImage] Using browser Image() for compression');
    const img = new Image();
    img.onload = () => {
      console.log('[compressImage] Image loaded:', { width: img.width, height: img.height });
      const origW = img.width;
      const origH = img.height;

      let w = origW;
      let h = origH;
      if (w > maxDimension || h > maxDimension) {
        if (w > h) {
          h = Math.round((h * maxDimension) / w);
          w = maxDimension;
        } else {
          w = Math.round((w * maxDimension) / h);
          h = maxDimension;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, 0, 0, w, h);

      const output = canvas.toDataURL('image/jpeg', quality);
      console.log('[compressImage] Compression complete:', {
        originalSize: `${origW}x${origH}`,
        compressedSize: `${w}x${h}`,
        outputLength: output.length,
      });
      resolve({
        dataUrl: output,
        originalWidth: origW,
        originalHeight: origH,
        compressedWidth: w,
        compressedHeight: h,
      });
    };
    img.onerror = (e) => {
      console.error('[compressImage] Image load error:', e);
      reject(new Error('Failed to load image for compression'));
    };

    // Ensure data URL prefix exists so Image can load it
    if (source.startsWith('data:')) {
      img.src = source;
    } else {
      img.src = `data:image/png;base64,${source}`;
    }
  });
}
