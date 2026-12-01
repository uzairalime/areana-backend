/** A venue can show at most this many clips. Photos are separate. */
export const MAX_VENUE_VIDEOS = 3;
/** Kept under the API box's memory: the file is stored as uploaded, not transcoded. */
export const MAX_VIDEO_BYTES = 30 * 1024 * 1024;

export type VideoExt = 'mp4' | 'webm' | 'mov';

/**
 * Accept MP4, MOV and WebM by their real bytes, not the file name.
 * A renamed photo must not land in the video list and then break the gallery.
 */
export function inspectVideoFile(file: {
  mimetype?: string;
  size?: number;
  buffer?: Buffer;
}): { ok: true; ext: VideoExt; contentType: string } | { ok: false; message: string } {
  const size = file.size ?? file.buffer?.length ?? 0;
  if (!file.buffer || file.buffer.length < 12 || size <= 0) {
    return { ok: false, message: 'Choose a video file' };
  }
  if (size > MAX_VIDEO_BYTES) {
    return { ok: false, message: 'Video must be under 30 MB' };
  }
  const mime = (file.mimetype ?? '').toLowerCase();
  const allowedMime =
    mime === 'video/mp4' ||
    mime === 'video/webm' ||
    mime === 'video/quicktime' ||
    mime === 'application/octet-stream' ||
    mime === '';
  if (!allowedMime) {
    return { ok: false, message: 'Only MP4, MOV and WebM videos are allowed' };
  }
  const buf = file.buffer;
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { ok: true, ext: 'webm', contentType: 'video/webm' };
  }
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii');
    if (brand.startsWith('qt')) {
      return { ok: true, ext: 'mov', contentType: 'video/quicktime' };
    }
    return { ok: true, ext: 'mp4', contentType: 'video/mp4' };
  }
  return { ok: false, message: 'That file is not a valid video' };
}
