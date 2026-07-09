import { NS } from "../../NetScriptDefinitions";
import { BASE_URL } from "arcade/config";

/**
 * Arcade bootstrapper (the Sphyxis pattern). You wget THIS file from the CDN,
 * then run it; it downloads ONE collection and unpacks everything into the
 * game's home filesystem. Nothing touches the network after this — the arcade
 * runs entirely from local files.
 *
 *   wget https://your.cdn/arcade/install.js arcade/install.js
 *   run arcade/install.js
 *   run arcade/install.js --base https://your.cdn/arcade   (override the URL)
 *
 * The collection is a JSON array of { filename, contents } holding: the
 * compiled arcade scripts, the vendor libraries (glkapi.js, zvm.js), and the
 * base64-encoded story files (zork1-3.z3.b64). ~700 KB, downloaded once.
 *
 * After it finishes:  run arcade/arcade.js
 */
export async function main(ns: NS): Promise<void> {
  const flags = ns.flags([["base", ""]]);
  const base = ((flags.base as string) || BASE_URL).replace(/\/+$/, "");
  const collectionUrl = `${base}/collection.json`;
  const tmp = "arcade/_collection.json";

  if (base.includes("CHANGE-ME")) {
    ns.tprint("ERROR: BASE_URL is still the placeholder. Pass --base <url>, or set it in arcade/config.ts before packaging.");
    return;
  }

  ns.tprint(`Downloading arcade from ${collectionUrl} ...`);
  const ok = await ns.wget(collectionUrl, tmp);
  if (!ok) {
    ns.tprint(`ERROR: wget failed for ${collectionUrl}. Check the URL / CORS.`);
    return;
  }

  let collection: { filename: string; contents: string }[];
  try {
    collection = JSON.parse(ns.read(tmp));
  } catch (err) {
    ns.tprint(`ERROR: collection.json is not valid JSON — ${String(err)}`);
    return;
  }

  let written = 0;
  for (const item of collection) {
    if (!item.filename || typeof item.contents !== "string") {
      ns.tprint(`WARN: skipping malformed entry: ${JSON.stringify(item).slice(0, 80)}`);
      continue;
    }
    ns.write(item.filename, item.contents, "w");
    written++;
  }
  ns.rm(tmp);

  ns.tprint(`Unpacked ${written} arcade file(s) to home. Nothing else will hit the network.`);
  ns.tprint("Ready. Run:  run arcade/arcade.js");
}
