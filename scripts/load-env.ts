/**
 * Loads connection settings for the CLI scripts.
 *
 * Next.js reads `.env.local` automatically; plain `tsx` does not, so the
 * scripts load it explicitly. `.env.local` wins over `.env`, matching Next's
 * own precedence, and neither file is ever committed.
 */

import { existsSync } from "node:fs";
import path from "node:path";

import dotenv from "dotenv";

for (const file of [".env.local", ".env"]) {
  const fullPath = path.join(process.cwd(), file);
  if (existsSync(fullPath)) dotenv.config({ path: fullPath });
}

export {};
