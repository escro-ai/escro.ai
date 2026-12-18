import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadEnv } from "./env.js";
import { buildServer } from "./server.js";

async function main(): Promise<void> {
  const env = loadEnv();
  const server = buildServer(env);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err: unknown) => {
  // stderr — stdout is reserved for the MCP JSON-RPC stream. The stack is printed without the cause chain: a wallet
  // refusal's cause is the parser's error, which can quote the secret.
  console.error(
    "[escro-mcp] fatal:",
    err instanceof Error ? (err.stack ?? err.message) : String(err),
  );
  process.exit(1);
});
