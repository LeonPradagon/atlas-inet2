import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const bundledGuide = join(__dirname, "deployment.md");
const sourceGuide = join(__dirname, "../../src/openapi/deployment.md");

const deploymentGuide = readFileSync(
  existsSync(bundledGuide) ? bundledGuide : sourceGuide,
  "utf8"
);

export const infrastructureSpecification = deploymentGuide.replace(
  /^# .*\r?\n+/, ""
);
