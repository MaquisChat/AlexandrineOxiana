#!/usr/bin/env node
// Check the packaged service's notices and the separate verbatim copies (R165).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { normaliseText } from "../../../scripts/notices/licence-texts.mjs";

const service = process.argv[2];
const dir = join(service, "node_modules", "playwright-core");
const { version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
const texts = readFileSync(join(service, "licences", "THIRD-PARTY-LICENCES.txt"), "utf8");
for (const file of ["LICENSE", "NOTICE", "ThirdPartyNotices.txt", "lib/serverRegistry.js.LICENSE", "lib/utilsBundle.js.LICENSE", "lib/webp_codec.LICENSE"]) {
  const original = readFileSync(join(dir, file), "utf8");
  const copy = readFileSync(join(service, "licences", "npm", `playwright-core@${version}`, file), "utf8");
  if (!original.trim() || !texts.includes(normaliseText(original)) || copy !== original) throw new Error(`playwright-core: ${file}`);
}
