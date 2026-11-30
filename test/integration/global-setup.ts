import pg from "pg";

const HTTP_URL = process.env.NODEDB_URL ?? "http://localhost:6480";
const PG_HOST = process.env.NODEDB_PG_HOST ?? "localhost";
const PG_PORT = Number(process.env.NODEDB_PG_PORT ?? 6432);
const PASSWORD = process.env.NODEDB_SUPERUSER_PASSWORD ?? "testpass123";

async function waitReady(timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetch(`${HTTP_URL}/health/ready`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline)
      throw new Error(`NodeDB not ready at ${HTTP_URL} after ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

// Bootstraps an API key over pgwire (the only way to get one) and shares it with the tests.
export default async function setup(project: {
  provide: (key: string, value: string) => void;
}): Promise<void> {
  await waitReady();
  const client = new pg.Client({
    host: PG_HOST,
    port: PG_PORT,
    user: "nodedb",
    password: PASSWORD,
    database: "default",
  });
  await client.connect();
  try {
    const res = await client.query("CREATE API KEY FOR nodedb");
    const key = res.rows[0]?.api_key as string | undefined;
    if (!key) throw new Error("CREATE API KEY returned no api_key");
    project.provide("nodedbApiKey", key);
  } finally {
    await client.end();
  }
  project.provide("nodedbUrl", HTTP_URL);
}

declare module "vitest" {
  export interface ProvidedContext {
    nodedbApiKey: string;
    nodedbUrl: string;
  }
}
