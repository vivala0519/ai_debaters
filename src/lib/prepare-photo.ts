import { MAX_PHOTO_BYTES, MAX_PHOTO_EDGE, MAX_PHOTO_FILE_BYTES, PHOTO_MIME, PHOTO_PREFIX } from "./photo";

export const PHOTO_TYPES = [PHOTO_MIME, "image/png", "image/webp"];
export const PHOTO_FILE_LIMIT_MB = MAX_PHOTO_FILE_BYTES / (1024 * 1024);

function readPhoto(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string" && reader.result.startsWith(PHOTO_PREFIX)) resolve(reader.result);
      else reject();
    };
    reader.onerror = () => reject();
    reader.readAsDataURL(blob);
  });
}

// Draw once to honor camera orientation and discard source metadata, including location.
export async function preparePhoto(file: File): Promise<string> {
  if (!PHOTO_TYPES.includes(file.type)) throw new Error("JPG, PNG, WebP 사진을 선택해주세요.");
  if (file.size > MAX_PHOTO_FILE_BYTES) throw new Error(`${PHOTO_FILE_LIMIT_MB}MB 이하의 사진을 선택해주세요.`);
  if (!file.size) throw new Error("빈 파일입니다. 다른 사진을 선택해주세요.");

  const canvas = document.createElement("canvas");
  try {
    const image = await createImageBitmap(file, { imageOrientation: "from-image" });
    try {
      const scale = Math.min(1, MAX_PHOTO_EDGE / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error();
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
    } finally {
      image.close();
    }
    for (const quality of [0.92, 0.82, 0.7, 0.55]) {
      const jpeg = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, PHOTO_MIME, quality));
      if (jpeg && jpeg.size > 0 && jpeg.size <= MAX_PHOTO_BYTES) return await readPhoto(jpeg);
    }
  } catch {
    throw new Error("사진을 읽을 수 없습니다. 다른 사진을 선택해주세요.");
  } finally {
    canvas.width = canvas.height = 0;
  }
  throw new Error("압축한 사진이 너무 큽니다. 더 작은 사진을 선택해주세요.");
}
