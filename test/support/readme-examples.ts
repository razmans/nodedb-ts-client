import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

// Keeps README.md honest: every ```ts fence is type-checked against src/ and, unless its first
// line is `// @check-only`, executed against a live Server. Each fence is a standalone module.

export interface Example {
  /** 1-based README line of the opening fence. */
  line: number;
  /** 1-based position among the ts fences; names the generated file `example-<n>.ts`. */
  index: number;
  code: string;
  runnable: boolean;
}

const ROOT = new URL("../../", import.meta.url);
const DIR = new URL(".readme-examples/", ROOT);
let runs = 0;
const fileName = (e: Example) => `example-${e.index}.ts`;

export function extractExamples(markdown: string): Example[] {
  const examples: Example[] = [];
  const lines = markdown.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]?.trim() !== "```ts") continue;
    const start = i;
    const body: string[] = [];
    for (i++; i < lines.length && lines[i]?.trim() !== "```"; i++) body.push(lines[i] ?? "");
    const checkOnly = body[0]?.trim() === "// @check-only";
    examples.push({
      line: start + 1,
      index: examples.length + 1,
      code: body.join("\n"),
      runnable: !checkOnly,
    });
  }
  return examples;
}

function write(examples: readonly Example[]): void {
  mkdirSync(DIR, { recursive: true });
  for (const e of examples) writeFileSync(new URL(fileName(e), DIR), `${e.code}\n`);
}

export function cleanupExamples(): void {
  rmSync(DIR, { recursive: true, force: true });
}

/** Returns the compiler errors (empty when all examples type-check), mapped to README lines. */
export async function typecheckExamples(examples: readonly Example[]): Promise<string[]> {
  write(examples);
  writeFileSync(
    new URL("tsconfig.json", DIR),
    JSON.stringify({
      extends: "../tsconfig.json",
      compilerOptions: { paths: { "@razman/nodedb-ts-client": ["../src/index.ts"] } },
      include: ["./*.ts"],
    }),
  );
  const output = await new Promise<string>((resolve) => {
    const child = spawn("npx", ["tsc", "--noEmit", "-p", DIR.pathname], { cwd: ROOT.pathname });
    let text = "";
    child.stdout.on("data", (d) => {
      text += d;
    });
    child.stderr.on("data", (d) => {
      text += d;
    });
    child.on("close", () => resolve(text));
  });
  const errors = output.split("\n").filter((l) => /error TS\d+/.test(l));
  return errors.map((l) => {
    const m = /example-(\d+)\.ts\((\d+),/.exec(l);
    const example = examples.find((e) => e.index === Number(m?.[1]));
    return example ? `${l} (README line ${example.line + Number(m?.[2])})` : l;
  });
}

/** Runs one example in-process; rejects if it throws. Needs NODEDB_URL and NODEDB_API_KEY set. */
export async function runExample(example: Example): Promise<void> {
  write([example]);
  // The query string defeats the module cache: a file name can be reused with other code.
  await import(/* @vite-ignore */ `${new URL(fileName(example), DIR).pathname}?run=${++runs}`);
}
