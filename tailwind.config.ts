import type { Config } from "tailwindcss";

/**
 * The palette is a record sleeve: near-black card stock, warm off-white ink,
 * and a single amber accent borrowed from a vinyl centre label. One accent
 * colour, used sparingly, is what keeps the interface from turning into a
 * dashboard.
 */
const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: {
          DEFAULT: "#0a0a0c",
          raised: "#121216",
          hover: "#191920",
          line: "#26262f",
        },
        paper: {
          DEFAULT: "#f2efe8",
          muted: "#a3a1ab",
          faint: "#6e6c78",
        },
        amber: {
          DEFAULT: "#e3a857",
          soft: "#f0c98a",
          dim: "#7a5a2c",
        },
      },
      fontFamily: {
        display: ["var(--font-display)", "Georgia", "serif"],
        sans: ["var(--font-sans)", "system-ui", "sans-serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
      maxWidth: { content: "68rem" },
      keyframes: {
        "fade-up": {
          from: { opacity: "0", transform: "translateY(6px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        shimmer: {
          "100%": { transform: "translateX(100%)" },
        },
      },
      animation: {
        "fade-up": "fade-up 240ms ease-out both",
        shimmer: "shimmer 1.6s infinite",
      },
    },
  },
  plugins: [],
};

export default config;
