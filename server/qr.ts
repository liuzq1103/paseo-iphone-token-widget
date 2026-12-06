import qrcode from "./vendor/qrcode-generator.cjs";

interface QrInstance {
  addData(data: string, mode?: "Byte"): void;
  make(): void;
  getModuleCount(): number;
  isDark(row: number, col: number): boolean;
}

type QrFactory = (typeNumber: number, level: "L" | "M" | "Q" | "H") => QrInstance;

const qrFactory: QrFactory =
  (qrcode as unknown as { default?: QrFactory }).default ?? (qrcode as unknown as QrFactory);

/**
 * Generates a compact, Paseo-compliant SVG QR code using horizontal run-length
 * encoding so the resulting markup stays well under 64 KiB and contains no
 * forbidden tags or attributes.
 */
export function renderQrSvg(text: string, margin = 3): string {
  const code = qrFactory(0, "M");
  code.addData(String(text), "Byte");
  code.make();
  const count = code.getModuleCount();
  const size = count + margin * 2;
  let path = "";
  for (let row = 0; row < count; row++) {
    let col = 0;
    while (col < count) {
      if (!code.isDark(row, col)) {
        col += 1;
        continue;
      }
      let run = 1;
      while (col + run < count && code.isDark(row, col + run)) {
        run += 1;
      }
      path += `M${col + margin} ${row + margin}h${run}v1h-${run}z`;
      col += run;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" fill="#ffffff"/><path d="${path}" fill="#000000"/></svg>`;
}
