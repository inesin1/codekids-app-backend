/** Определяет тип картинки по сигнатуре, а не по заявленному клиентом Content-Type. */
export function imageMimeType(data: Uint8Array) {
  const header = String.fromCharCode(...data.subarray(0, 12));
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (header.slice(0, 4) === 'RIFF' && header.slice(8) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}
