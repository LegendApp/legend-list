import type { Options } from "tsup";
import config from "../../tsup.config";

export default (config as Options[]).map((options) => ({ ...options, outDir: "scripts/experimental/dist" }));
