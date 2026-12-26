import * as fs from "fs";
import * as path from "path";

export interface HelmChartRef {
  chart: string;
  version: string;
  registryUrl: string;
}

export interface DockerImageRef {
  image: string;
  tag: string;
  digest: string;
}

export interface GoModuleRef {
  moduleName: string;
  version: string;
}

interface VersionsFile {
  helm: Record<string, HelmChartRef>;
  docker: Record<string, DockerImageRef>;
  go: Record<string, GoModuleRef>;
}

const versionsPath = path.join(__dirname, "version-pins.json");
const versions: VersionsFile = JSON.parse(fs.readFileSync(versionsPath, "utf8"));

export function helmChart(name: keyof VersionsFile["helm"]): HelmChartRef {
  const ref = versions.helm[name as string];
  if (!ref) throw new Error(`Unknown helm chart "${String(name)}" in lib/version-pins.json`);
  return ref;
}

export function helmRepoHosts(): string[] {
  return [...new Set(Object.values(versions.helm).map((r) => new URL(r.registryUrl).hostname))].sort();
}

export function dockerImage(name: keyof VersionsFile["docker"]): string {
  const ref = dockerImageRef(name);
  return `${ref.image}:${ref.tag}@${ref.digest}`;
}

export function dockerImageRef(name: keyof VersionsFile["docker"]): DockerImageRef {
  const ref = versions.docker[name as string];
  if (!ref) throw new Error(`Unknown docker image "${String(name)}" in lib/version-pins.json`);
  return ref;
}

export function goModule(name: keyof VersionsFile["go"]): GoModuleRef {
  const ref = versions.go[name as string];
  if (!ref) throw new Error(`Unknown go module "${String(name)}" in lib/version-pins.json`);
  return ref;
}
