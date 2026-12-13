/**
 * Frames to a moving picture: an MP4 through ffmpeg when this computer has
 * it, otherwise an animated GIF written here in plain JavaScript (one shared
 * palette of 256 colors, lightly dithered so a soft backdrop does not band).
 */
import { spawn, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";

let ffmpegChecked;
/** Whether ffmpeg runs here. */
export function hasFfmpeg() {
  if (ffmpegChecked === undefined) {
    try {
      ffmpegChecked = spawnSync("ffmpeg", ["-hide_banner", "-version"], { stdio: "ignore", timeout: 8000 }).status === 0;
    } catch {
      ffmpegChecked = false;
    }
  }
  return ffmpegChecked;
}

/**
 * Writes frames ({ rgb: Uint8Array, width, height, png }) to `file` without
 * its extension; answers { path, format, bytes }. format: "mp4", "gif" or
 * "auto" (mp4 when ffmpeg is here).
 */
export async function writeVideo(frames, file, { fps = 24, format = "auto", loops = 1 } = {}) {
  const want = format === "auto" ? (hasFfmpeg() ? "mp4" : "gif") : format;
  if (want === "mp4") {
    if (!hasFfmpeg()) throw new Error("an MP4 needs ffmpeg on this computer; ask for format gif instead");
    const path = `${file}.mp4`;
    await mp4(frames, path, fps, loops);
    return { path, format: "mp4" };
  }
  if (want !== "gif") throw new Error(`format must be mp4, gif or auto (got ${format})`);
  const path = `${file}.gif`;
  const bytes = gif(frames, fps);
  writeFileSync(path, bytes);
  return { path, format: "gif", bytes: bytes.length };
}

function mp4(frames, path, fps, loops) {
  return new Promise((done, fail) => {
    const p = spawn(
      "ffmpeg",
      [
        "-hide_banner", "-loglevel", "error", "-y",
        "-f", "image2pipe", "-framerate", String(fps), "-i", "-",
        ...(loops > 1 ? ["-filter_complex", `loop=${loops - 1}:${frames.length}:0`] : []),
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "17", "-preset", "slow",
        "-movflags", "+faststart",
        // Even sides, which yuv420p needs.
        "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2",
        path,
      ],
      { stdio: ["pipe", "ignore", "pipe"] },
    );
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("error", fail);
    p.on("close", (code) => (code === 0 ? done() : fail(new Error(`ffmpeg: ${err.trim() || `exit ${code}`}`))));
    for (const f of frames) p.stdin.write(Buffer.from(f.png));
    p.stdin.end();
  });
}

/* ---------- GIF ---------- */

/** 256 colors that cover the frames: median cut over a sample of their pixels. */
function palette(frames) {
  const sample = [];
  const stride = Math.max(1, Math.floor((frames.length * frames[0].width * frames[0].height) / 120000));
  let k = 0;
  for (const f of frames)
    for (let i = 0; i < f.rgb.length; i += 3, k++)
      if (k % stride === 0) sample.push([f.rgb[i], f.rgb[i + 1], f.rgb[i + 2]]);
  let boxes = [sample];
  while (boxes.length < 256) {
    // Split the box with the widest spread of any channel.
    let best = -1,
      bi = -1,
      bc = 0;
    boxes.forEach((b, i) => {
      if (b.length < 2) return;
      for (let c = 0; c < 3; c++) {
        let lo = 255,
          hi = 0;
        for (const p of b) {
          if (p[c] < lo) lo = p[c];
          if (p[c] > hi) hi = p[c];
        }
        // Weighted by how many pixels it holds, so big flat areas get shades.
        const score = (hi - lo) * Math.sqrt(b.length);
        if (score > best) [best, bi, bc] = [score, i, c];
      }
    });
    if (bi < 0 || best <= 0) break;
    const b = boxes[bi].sort((p, q) => p[bc] - q[bc]);
    const mid = b.length >> 1;
    boxes.splice(bi, 1, b.slice(0, mid), b.slice(mid));
  }
  const pal = boxes.map((b) => {
    const s = [0, 0, 0];
    for (const p of b) for (let c = 0; c < 3; c++) s[c] += p[c];
    return s.map((v) => Math.round(v / Math.max(1, b.length)));
  });
  while (pal.length < 256) pal.push([0, 0, 0]);
  return pal;
}

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

function indexFrames(frames, pal) {
  const cache = new Map();
  const nearest = (r, g, b) => {
    const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
    let v = cache.get(key);
    if (v !== undefined) return v;
    let best = 1e9;
    for (let i = 0; i < pal.length; i++) {
      const dr = pal[i][0] - r,
        dg = pal[i][1] - g,
        db = pal[i][2] - b;
      const d = dr * dr * 2 + dg * dg * 4 + db * db * 3;
      if (d < best) [best, v] = [d, i];
    }
    cache.set(key, v);
    return v;
  };
  return frames.map((f) => {
    const out = new Uint8Array(f.width * f.height);
    for (let y = 0; y < f.height; y++)
      for (let x = 0; x < f.width; x++) {
        const i = y * f.width + x;
        const d = (BAYER[(y & 3) * 4 + (x & 3)] - 7.5) * 1.6;
        const c = (v) => Math.max(0, Math.min(255, Math.round(v + d)));
        out[i] = nearest(c(f.rgb[i * 3]), c(f.rgb[i * 3 + 1]), c(f.rgb[i * 3 + 2]));
      }
    return out;
  });
}

/** GIF LZW for 8-bit indices, packed into sub-blocks. */
function lzw(indices) {
  const clear = 256,
    stop = 257;
  const bytes = [];
  let cur = 0,
    bits = 0,
    size = 9;
  const put = (code) => {
    cur |= code << bits;
    bits += size;
    while (bits >= 8) {
      bytes.push(cur & 255);
      cur >>>= 8;
      bits -= 8;
    }
  };
  let dict = new Map(),
    next = 258;
  put(clear);
  let w = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = w * 256 + k;
    const found = dict.get(key);
    if (found !== undefined) {
      w = found;
      continue;
    }
    put(w);
    if (next < 4096) {
      dict.set(key, next++);
      if (next > 1 << size && size < 12) size++;
    } else {
      put(clear);
      dict = new Map();
      next = 258;
      size = 9;
    }
    w = k;
  }
  put(w);
  put(stop);
  if (bits > 0) bytes.push(cur & 255);
  const out = [];
  for (let i = 0; i < bytes.length; i += 255) {
    const n = Math.min(255, bytes.length - i);
    out.push(n, ...bytes.slice(i, i + n));
  }
  out.push(0);
  return out;
}

export function gif(frames, fps = 24) {
  const { width, height } = frames[0];
  const pal = palette(frames);
  const idx = indexFrames(frames, pal);
  const parts = [];
  const u16 = (v) => [v & 255, (v >> 8) & 255];
  parts.push(Buffer.from("GIF89a"));
  parts.push(Buffer.from([...u16(width), ...u16(height), 0xf7, 0, 0]));
  parts.push(Buffer.from(pal.flat()));
  // Loop for ever.
  parts.push(Buffer.from([0x21, 0xff, 11, ...Buffer.from("NETSCAPE2.0"), 3, 1, 0, 0, 0]));
  const delay = Math.max(2, Math.round(100 / fps));
  for (const f of idx) {
    parts.push(Buffer.from([0x21, 0xf9, 4, 0x04, ...u16(delay), 0, 0]));
    parts.push(Buffer.from([0x2c, 0, 0, 0, 0, ...u16(width), ...u16(height), 0]));
    parts.push(Buffer.from([8, ...lzw(f)]));
  }
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}
