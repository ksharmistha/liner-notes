import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

const compat = new FlatCompat({ baseDirectory: dirname(fileURLToPath(import.meta.url)) });

export default [
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  { ignores: [".next/**", "node_modules/**", "data/.cache/**"] },
  {
    rules: {
      // The service layer casts driver rows into the app's own types; the
      // boundary is deliberate and documented there.
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
];
