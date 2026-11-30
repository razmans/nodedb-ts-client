import { readFileSync } from "node:fs";
import { afterAll, describe, expect, inject, it } from "vitest";
import {
  cleanupExamples,
  extractExamples,
  runExample,
  typecheckExamples,
} from "../support/readme-examples.js";

function only(markdown: string) {
  const [example] = extractExamples(markdown);
  if (!example) throw new Error("no ts example in the snippet");
  return example;
}

const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");

afterAll(() => cleanupExamples());

describe("the example checker itself", () => {
  it("extracts ts fences, honouring the check-only marker", () => {
    const md = [
      "```ts",
      "export const a = 1;",
      "```",
      "```sh",
      "npm i",
      "```",
      "```ts",
      "// @check-only",
      "export const b = 2;",
      "```",
    ].join("\n");
    const examples = extractExamples(md);
    expect(examples.map((e) => [e.line, e.runnable])).toEqual([
      [1, true],
      [7, false],
    ]);
  });

  it("reports a type error in an example, with its README line", async () => {
    const bad = only(
      '```ts\nimport { createClient } from "@razman/nodedb-ts-client";\ncreateClient({ url: 42 });\n```',
    );
    const errors = await typecheckExamples([bad]);
    expect(errors.join("\n")).toMatch(/example-1\.ts/);
    expect(errors.join("\n")).toMatch(/TS2322/);
  });

  it("passes a correct example", async () => {
    const good = only(
      '```ts\nimport { createClient } from "@razman/nodedb-ts-client";\ncreateClient({ url: "http://localhost:1", credential: "x" });\n```',
    );
    expect(await typecheckExamples([good])).toEqual([]);
  });

  it("fails a runnable example that throws at run time", async () => {
    const bad = only('```ts\nexport {};\nthrow new Error("stale example");\n```');
    await expect(runExample(bad)).rejects.toThrow("stale example");
  });
});

describe("README.md examples", () => {
  const examples = extractExamples(readme);

  it("has examples", () => {
    expect(examples.length).toBeGreaterThan(5);
  });

  it("all type-check", async () => {
    expect(await typecheckExamples(examples)).toEqual([]);
  }, 120_000);

  for (const example of examples.filter((e) => e.runnable)) {
    it(`runs the example at README line ${example.line}`, async () => {
      process.env.NODEDB_URL = inject("nodedbUrl");
      process.env.NODEDB_API_KEY = inject("nodedbApiKey");
      await runExample(example);
    });
  }
});
