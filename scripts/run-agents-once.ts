import Module from "module";
import path from "path";

// Map "@/*" imports to project root so ts-node can run Next.js lib modules directly
const rootDir = path.resolve(__dirname, "..");
const origResolve = (Module as any)._resolveFilename;
(Module as any)._resolveFilename = function (request: string, parent: any, isMain: boolean, options: any) {
  if (request.startsWith("@/")) {
    return origResolve.call(this, path.join(rootDir, request.slice(2)), parent, isMain, options);
  }
  return origResolve.call(this, request, parent, isMain, options);
};

async function main() {
  const { runAllAgents } = await import("../lib/agents/orchestrator");
  const { prisma } = await import("../lib/prisma");
  try {
    const result = await runAllAgents("MANUAL");
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("Agent scan failed:", err);
  process.exit(1);
});
