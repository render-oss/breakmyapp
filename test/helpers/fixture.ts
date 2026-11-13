import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export interface Fixture {
  url: string;
  stop(): Promise<void>;
}

export async function startFixture(
  name: "broken" | "healthy" | "writes" | "inputs" | "assertions" | "shapes" | "accounts" | "state",
  basePort: number,
  env: Record<string, string> = {},
): Promise<Fixture> {
  // BMA_PORT_OFFSET moves every fixture port, so two suites can run at once (one per engine, or one per checkout).
  const port = basePort + Number(process.env.BMA_PORT_OFFSET ?? 0);
  const child: ChildProcess = spawn(process.execPath, [path.join(root, "fixtures", name, "server.mjs")], {
    env: { ...process.env, ...env, PORT: String(port) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${name} fixture did not start`)), 10_000);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes("listening")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`${name} fixture exited with ${code}`));
    });
  });
  return {
    url: `http://127.0.0.1:${port}/`,
    stop: () =>
      new Promise((resolve) => {
        child.once("exit", () => resolve());
        child.kill();
      }),
  };
}
