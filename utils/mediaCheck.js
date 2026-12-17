// Checks of uploaded files by their real content, not by the MIME type or the name sent by the browser.
const path = require('path');

/** Container formats accepted as video sources (format_name reported by ffprobe). */
const VIDEO_FORMATS = new Set(['mov', 'mp4', 'm4a', '3gp', '3g2', 'mj2', 'matroska', 'webm', 'avi', 'mpegts', 'flv', 'mpeg', 'ogg']);
/** Codecs of still images: ffprobe reports pictures as a video stream too. */
const IMAGE_CODECS = new Set(['png', 'mjpeg', 'gif', 'webp', 'bmp', 'tiff', 'jpeg2000', 'apng', 'svg']);
/** File extensions under which a video source may be stored. */
const VIDEO_EXT = new Set(['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi', '.ts', '.flv', '.mpg', '.mpeg', '.ogv', '.3gp']);

/** Returns an error text when the ffprobe result is not a playable video, otherwise null. */
function videoProblem(info) {
  if (!info || !info.format || !Array.isArray(info.streams)) return 'The file is not a valid video';
  const formats = String(info.format.format_name || '').split(',');
  if (!formats.some((f) => VIDEO_FORMATS.has(f))) return 'Unsupported file format';
  const video = info.streams.find((s) => s.codec_type === 'video' && !IMAGE_CODECS.has(s.codec_name)
    && !(s.disposition && s.disposition.attached_pic));
  if (!video) return 'The file has no video stream';
  if (!(Number(info.format.duration) > 0)) return 'The video has no duration';
  return null;
}

/** Extension for storing a source file, or null when the name does not look like a video. */
function videoExt(name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  return VIDEO_EXT.has(ext) ? ext : null;
}

/** Image type of an avatar by its first bytes (the file signature): '.jpg', '.png', '.webp' or null. */
function imageExt(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return '.webp';
  return null;
}

module.exports = { videoProblem, videoExt, imageExt, VIDEO_EXT };
