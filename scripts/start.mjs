import concurrently from "concurrently";

process.loadEnvFile();
process.env.NODE_ENV = "production";

const { result } = concurrently(
  [
    { command: "npm run start:api", name: "api", prefixColor: "cyan" },
    { command: "npm run start:web", name: "web", prefixColor: "magenta" },
  ],
  { prefix: "name", killOthersOn: ["failure", "success"], handleInput: true },
);

try {
  await result;
} catch {
  process.exitCode = 1;
}
