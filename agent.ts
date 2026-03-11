// OTel + Langfuse must be initialized before Anthropic is instantiated,
// and after dotenv has loaded env vars (guaranteed by -r dotenv/config).
import { NodeSDK } from "@opentelemetry/sdk-node";
import { LangfuseSpanProcessor } from "@langfuse/otel";
import { AnthropicInstrumentation } from "@arizeai/openinference-instrumentation-anthropic";
import Anthropic from "@anthropic-ai/sdk";
import * as fs from "fs";
import * as path from "path";

const instrumentation = new AnthropicInstrumentation();
instrumentation.manuallyInstrument(Anthropic);

const spanProcessor = new LangfuseSpanProcessor({ shouldExportSpan: () => true });
const sdk = new NodeSDK({
  spanProcessors: [spanProcessor],
  instrumentations: [instrumentation],
});
sdk.start();

const client = new Anthropic();

// Level 1: load just name + description from each skill's SKILL.md
function loadSkillMetadata(): string {
  const skillsDir = ".claude/skills";
  const skills = fs.readdirSync(skillsDir).map((name) => {
    const skillMd = fs.readFileSync(
      path.join(skillsDir, name, "SKILL.md"),
      "utf8"
    );
    // Match multi-line description block in YAML front matter
    const descMatch = skillMd.match(/description:\s*>?\s*\n\s+(.+)/);
    return `- ${name}: ${descMatch?.[1]?.trim() ?? "(no description)"}`;
  });
  return `Available skills:\n${skills.join("\n")}`;
}

const MOCK_PLAIN_DATA = `
Here is the Plain support data for this customer (mock):

Threads (last 30 days):
- [OPEN, ESCALATED] "API returning 500s intermittently" — opened 3 days ago, no reply from us
- [OPEN, ESCALATED] "Webhook events delayed by 10+ minutes" — opened 5 days ago, no reply from us
- [OPEN] "How do we increase rate limits?" — opened 7 days ago, no reply from us
- [CLOSED] "Onboarding call follow-up" — closed 14 days ago, resolved

Customer profile:
- Company: as specified in the request
- Champion: Alice Johnson (alice@rematiq.com)
- Plan: Growth
- Last login: 14 days ago
`;

async function run(request: string, useMockData = false): Promise<void> {
  const skillMetadata = loadSkillMetadata();

  if (!useMockData && !process.env.PLAIN_MCP_TOKEN) {
    throw new Error("PLAIN_MCP_TOKEN is not set in .env");
  }

  const systemPrompt = `You are a central customer success agent.

${skillMetadata}

When a skill is relevant, read its SKILL.md from .claude/skills/<name>/SKILL.md
and follow its instructions.${useMockData ? "" : " You have access to Plain via MCP to look up customer data."}`;

  const messages: Anthropic.MessageParam[] = [
    {
      role: "user",
      content: useMockData
        ? `${request}\n\n[Plain data already retrieved — use this, do not call any tools]\n${MOCK_PLAIN_DATA}`
        : request,
    },
  ];

  // Use `any` cast to pass beta parameters (mcp_servers, bash tool) not yet
  // reflected in the SDK's TypeScript types.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const createParams: any = {
    model: "claude-opus-4-6",
    max_tokens: 4096,
    system: systemPrompt,
    messages,
  };

  if (!useMockData) {
    createParams.mcp_servers = [
      {
        type: "url",
        url: "https://mcp.plain.com/mcp",
        headers: { Authorization: `Bearer ${process.env.PLAIN_MCP_TOKEN}` },
      },
    ];
    createParams.tools = [{ type: "bash_20250124", name: "bash" }];
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const response = await (client.messages.create as any)(createParams);

  const text = (response.content as Anthropic.ContentBlock[])
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");

  if (!text) {
    console.error("No text in response. Full content:", JSON.stringify((response as Anthropic.Message).content, null, 2));
    process.exit(1);
  }

  const parsed = JSON.parse(text);
  console.log(JSON.stringify(parsed, null, 2));
}

const args = process.argv.slice(2);
const mockIndex = args.indexOf("--mock");
const isMock = mockIndex !== -1;
if (isMock) args.splice(mockIndex, 1);
const request = args.join(" ");

if (!request) {
  console.error('Usage: ts-node -r dotenv/config agent.ts "hot customer overview for Acme Corp" [--mock]');
  process.exit(1);
}

async function flush() {
  await spanProcessor.forceFlush();
  await sdk.shutdown();
}

run(request, isMock)
  .then(() => flush())
  .catch((err) => {
    console.error("Error:", err.message ?? err);
    flush().then(() => process.exit(1));
  });
