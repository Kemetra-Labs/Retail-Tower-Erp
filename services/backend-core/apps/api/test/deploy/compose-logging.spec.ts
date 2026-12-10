/**
 * RT-1770 (PERF-INF-05) — bounded container logs on every deploy service.
 *
 * Docker's json-file driver keeps a container's logs forever unless `max-size` / `max-file`
 * are set, which slowly fills a long-running host's disk. Every service in the prod template
 * uses the shared `x-logging` anchor, and the release override (layered on top of the prod
 * template) neither drops nor overrides it. Static checks only (no Docker).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as yaml from "js-yaml";

const repoRoot = resolve(__dirname, "..", "..", "..", "..");
const read = (rel: string): string => readFileSync(resolve(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");

const RESET = Symbol("compose !reset");
const composeSchema = yaml.DEFAULT_SCHEMA.extend(new yaml.Type("!reset", { kind: "scalar", construct: () => RESET }));

interface ComposeFile {
  readonly services: Record<string, Record<string, unknown>>;
}

const EXPECTED_LOGGING = { driver: "json-file", options: { "max-size": "10m", "max-file": "5" } };

describe("RT-1770 container log rotation", () => {
  const prod = yaml.load(read("docker-compose.prod.yml")) as ComposeFile & { "x-logging": unknown };
  const release = yaml.load(read("docker-compose.release.yml"), { schema: composeSchema }) as ComposeFile;

  it("defines one bounded json-file logging anchor", () => {
    expect(prod["x-logging"]).toEqual(EXPECTED_LOGGING);
  });

  it.each(Object.keys(prod.services))("prod service %s uses it", (name) => {
    expect(prod.services[name]!["logging"]).toEqual(EXPECTED_LOGGING);
  });

  it("covers the services the deploy runs", () => {
    expect(Object.keys(prod.services).sort()).toEqual(["api", "caddy", "datadog-agent", "migrate", "redis", "worker"]);
  });

  it("the release override only swaps images, so its services keep the prod logging", () => {
    for (const [name, service] of Object.entries(release.services)) {
      expect(Object.keys(prod.services)).toContain(name);
      expect(service).not.toHaveProperty("logging");
    }
  });
});
