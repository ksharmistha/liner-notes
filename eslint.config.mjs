import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

const compat = new FlatCompat({ baseDirectory: dirname(fileURLToPath(import.meta.url)) });

const config = [
  {
    // Build output, dependencies, the MusicBrainz response cache, and
    // `next-env.d.ts` — which Next regenerates on every build and which is
    // gitignored, so lint findings in it can never be acted on.
    ignores: [
      ".next/**",
      "node_modules/**",
      "data/.cache/**",
      "next-env.d.ts",
      "tsconfig.tsbuildinfo",
    ],
  },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    rules: {
      // The service layer casts driver rows into the app's own types; the
      // boundary is deliberate and documented there.
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
];

export default config;
