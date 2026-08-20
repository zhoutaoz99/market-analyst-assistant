import concurrently from "concurrently";

process.loadEnvFile();
process.env.NODE_ENV = "development";

const { result } = concurrently(
  [
    { command: "npm run dev:api", name: "api", prefixColor: "cyan" },
    { command: "npm run dev:web", name: "web", prefixColor: "magenta" },
  ],
  { prefix: "name", killOthersOn: ["failure", "success"], handleInput: true },
);

try {
  await result;
} catch {
  process.exitCode = 1;
}
