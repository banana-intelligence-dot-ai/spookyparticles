import { ImageResponse } from "next/og";
import { LOGO_GREEN, LOGO_INK, LOGO_TILE, MARK } from "@/components/logo";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

/** Home-screen icon: the favicon's "s." on the brand near-black. The tile fills the square edge to edge, because iOS puts black behind a transparent icon (and rounds the corners itself). */
export default function AppleIcon() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: LOGO_TILE }}>
        <svg width="180" height="180" viewBox="0 0 180 180">
          <rect width="180" height="180" fill={LOGO_TILE} />
          <g transform="translate(18 18) scale(4.5)">
            <path d={MARK.d} fill={LOGO_INK} />
            <circle cx={MARK.dot.cx} cy={MARK.dot.cy} r={MARK.dot.r} fill={LOGO_GREEN} />
          </g>
        </svg>
      </div>
    ),
    size,
  );
}
