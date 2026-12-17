const { test } = require('node:test');
const assert = require('node:assert/strict');
const { videoProblem, videoExt, imageExt } = require('../utils/mediaCheck');

const probe = (format, streams, duration = '10') => ({ format: { format_name: format, duration }, streams });

test('upload check: real videos pass, pictures and playlists are rejected', () => {
  assert.equal(videoProblem(probe('mov,mp4,m4a,3gp,3g2,mj2', [{ codec_type: 'video', codec_name: 'h264' }])), null);
  assert.equal(videoProblem(probe('matroska,webm', [{ codec_type: 'video', codec_name: 'vp9' }])), null);
  assert.ok(videoProblem(probe('png_pipe', [{ codec_type: 'video', codec_name: 'png' }], 'N/A')));
  assert.ok(videoProblem(probe('gif', [{ codec_type: 'video', codec_name: 'gif' }])));
  assert.ok(videoProblem(probe('hls', [{ codec_type: 'video', codec_name: 'h264' }])));
  assert.ok(videoProblem(probe('mp3', [{ codec_type: 'audio', codec_name: 'mp3' },
    { codec_type: 'video', codec_name: 'mjpeg', disposition: { attached_pic: 1 } }])));
  assert.ok(videoProblem(probe('mov,mp4,m4a,3gp,3g2,mj2', [{ codec_type: 'video', codec_name: 'h264' }], 'N/A')));
});

test('upload check: only video extensions are stored', () => {
  assert.equal(videoExt('clip.MP4'), '.mp4');
  assert.equal(videoExt('clip.webm'), '.webm');
  assert.equal(videoExt('page.html'), null);
  assert.equal(videoExt('image.svg'), null);
  assert.equal(videoExt('noext'), null);
});

test('avatar type comes from the file signature', () => {
  const pad = Buffer.alloc(16);
  assert.equal(imageExt(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), pad])), '.jpg');
  assert.equal(imageExt(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pad])), '.png');
  assert.equal(imageExt(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), '.webp');
  assert.equal(imageExt(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), null);
  assert.equal(imageExt(Buffer.from('<html><script>alert(1)</script></html>')), null);
});

test('an error in an async route goes to the error handler instead of stopping the server', async () => {
  require('../utils/asyncErrors');
  const express = require('express');
  const app = express();
  app.get('/boom', async () => { throw new Error('boom'); });
  app.use((err, req, res, next) => res.status(500).json({ error: err.message }));
  const server = app.listen(0);
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/boom`);
    assert.equal(r.status, 500);
    assert.deepEqual(await r.json(), { error: 'boom' });
  } finally {
    server.close();
  }
});
