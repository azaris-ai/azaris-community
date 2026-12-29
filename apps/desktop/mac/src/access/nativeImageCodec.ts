// ImageCodec over Electron nativeImage. Formats nativeImage can't decode
// (HEIC, WebP, some GIFs) are first converted to PNG with macOS `sips`.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { nativeImage, type NativeImage } from "electron";
import type { DecodedImage, ImageCodec } from "../executors/images";

function wrap(img: NativeImage): DecodedImage {
  const { width, height } = img.getSize();
  return {
    width,
    height,
    hasAlpha() {
      const bmp = img.toBitmap(); // BGRA
      for (let i = 3; i < bmp.length; i += 4) if (bmp[i]! < 255) return true;
      return false;
    },
    resize: (w, h) => wrap(img.resize({ width: w, height: h, quality: "best" })),
    toJPEG: (q) => img.toJPEG(q),
    toPNG: () => img.toPNG(),
  };
}

function sipsToPng(src: string, dest: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile("/usr/bin/sips", ["-s", "format", "png", src, "--out", dest], { timeout: 30_000 }, (err) => resolve(!err));
  });
}

export const nativeImageCodec: ImageCodec = {
  async decode(file) {
    const img = nativeImage.createFromPath(file);
    if (!img.isEmpty()) return wrap(img);
    if (process.platform !== "darwin") return null;
    const tmp = path.join(os.tmpdir(), `azaris-img-${randomBytes(6).toString("hex")}.png`);
    try {
      if (!(await sipsToPng(file, tmp))) return null;
      const converted = nativeImage.createFromPath(tmp);
      return converted.isEmpty() ? null : wrap(converted);
    } finally {
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
    }
  },
};
