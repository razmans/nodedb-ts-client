import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as api from "../../src/index.js";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

describe("package entry point", () => {
  it("exports the public API", () => {
    expect(api.createClient).toBeTypeOf("function");
    expect(api.createQuery).toBeTypeOf("function");
    expect(api.ValidationError).toBeTypeOf("function");
  });

  it("states the same minimum Node version in package.json and the README", () => {
    // AbortSignal.any, used by client.ts, arrived in Node 20.3.0.
    const engines = (JSON.parse(read("package.json")) as { engines: { node: string } }).engines;
    expect(engines.node).toBe(">=20.3");
    expect(read("README.md")).toContain("Node 20.3");
  });
});
