import * as esbuild from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

await esbuild.build({
  entryPoints: [path.join(rootDir, "src/firebase/client.ts")],
  outfile: path.join(rootDir, "src/js/utils/firebase-sdk.min.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2020"],
  minify: true,
  sourcemap: false,
  logLevel: "warning"
});

console.log("[STAGE//OS] Firebase client bundle built -> src/js/utils/firebase-sdk.min.js");
