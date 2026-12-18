/** @type {import('tailwindcss').Config} */
export default {
  content: ["./src/**/*.{astro,html,js,jsx,md,mdx,ts,tsx}"],
  theme: {
    extend: {
      colors: {
        terminal: {
          black: "#0a0a0a",
          accent: "#ff4d4d",
          // Alias histórico: «green» es el acento rojo terminal
          green: "#ff4d4d",
          cyan: "#22d3ee",
          orange: "#f97316",
          yellow: "#eab308",
          gray: "#141414",
          border: "#262626",
          light: "#e6e6e6",
          muted: "#a3a3a3",
        },
      },
      fontFamily: {
        sans: ["Inter", "ui-sans-system", "system-ui", "-apple-system", "'Segoe UI'", "Roboto", "sans-serif"],
        mono: ["'JetBrains Mono'", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
      boxShadow: {
        glow: "0 0 0 1px rgba(255, 77, 77, 0.25)",
        "glow-strong": "0 0 0 1px rgba(255, 77, 77, 0.45), 0 0 18px rgba(255, 77, 77, 0.12)",
        neon: "0 0 12px rgba(255, 77, 77, 0.35), 0 0 32px rgba(34, 211, 238, 0.12)",
      },
    },
  },
  plugins: [],
};
