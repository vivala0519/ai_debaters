// The browser normalizes a single attachment before it reaches the debate API.
export const PHOTO_MIME = "image/jpeg";
export const PHOTO_PREFIX = `data:${PHOTO_MIME};base64,`;
export const MAX_PHOTO_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
export const MAX_PHOTO_EDGE = 2048;
