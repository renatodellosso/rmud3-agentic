import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { createClient } from "@rmud3/sdk";
import { GameHost, type AgentCredentials } from "./host.js";
import { createMcpServer } from "./server.js";

export type AgentEntry = {
  id: string;
  token: string;
  credentials?: AgentCredentials;
  saveId?: string;
  allowAccountTools?: boolean;
  allowGuildKick?: boolean;
};

export type FleetOptions = {
  secret: string;
  emailDomain?: string;
  maxAgents?: number;
  allowAccountTools?: boolean;
  allowGuildKick?: boolean;
};

export type HttpMcpOptions = {
  gameUrl: string;
  agents?: AgentEntry[];
  fleet?: FleetOptions;
  host?: string;
  port?: number;
  idleTimeoutMs?: number;
  timeoutMs?: number;
  maxWaitMs?: number;
};

type AgentSession = {
  agentId: string;
  sessionId: string;
  host: GameHost;
  transport: StreamableHTTPServerTransport;
  lastUsedAt: number;
};

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > 1_048_576) throw new Error("Request body too large");
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : undefined;
}

const agentIdPattern = /^[a-zA-Z0-9._-]{1,64}$/;

export function createHttpMcpServer(options: HttpMcpOptions) {
  // Fleet turns can spend 20 minutes generating and running local scripts.
  const idleTimeoutMs = options.idleTimeoutMs ?? (options.fleet ? 25 : 5) * 60_000;
  const tokens = (options.agents ?? []).map(agent => ({ agent, hash: digest(agent.token) }));
  const fleet = options.fleet;
  const fleetHash = fleet ? digest(fleet.secret) : undefined;
  const fleetDomain = fleet?.emailDomain ?? "agents.local";
  const fleetAgents = new Map<string, AgentEntry>();
  const sessions = new Map<string, AgentSession>();
  const activeAgentSession = new Map<string, string>();

  function deriveFleetAgent(agentId: string): AgentEntry {
    const existing = fleetAgents.get(agentId);
    if (existing) return existing;
    const tag = createHash("sha256").update(agentId).digest("hex").slice(0, 12);
    const username = `agent_${tag}`;
    const email = `${username}@${fleetDomain}`;
    // Deterministic secret-keyed password so a replica keeps the same account across MCP restarts.
    const password = createHmac("sha256", fleet!.secret).update(`pwd:${agentId}`).digest("hex").slice(0, 32);
    const entry: AgentEntry = {
      id: `fleet:${agentId}`,
      token: fleet!.secret,
      credentials: { autoProvision: true, email, username, password },
      allowAccountTools: fleet!.allowAccountTools ?? false,
      allowGuildKick: fleet!.allowGuildKick ?? true,
    };
    fleetAgents.set(agentId, entry);
    return entry;
  }

  function authenticate(req: IncomingMessage):
    | { ok: true; agent: AgentEntry }
    | { ok: false; status: number; error: string } {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) return { ok: false, status: 401, error: "Unauthorized" };
    const candidate = digest(header.slice(7));
    for (const entry of tokens) {
      if (timingSafeEqual(entry.hash, candidate)) return { ok: true, agent: entry.agent };
    }
    if (fleet && fleetHash && timingSafeEqual(fleetHash, candidate)) {
      const rawId = req.headers["x-agent-id"];
      const agentId = typeof rawId === "string" ? rawId.trim() : "";
      if (!agentIdPattern.test(agentId)) {
        return { ok: false, status: 400, error: "Missing or invalid X-Agent-Id header" };
      }
      if (!fleetAgents.has(agentId) && fleet.maxAgents !== undefined && fleetAgents.size >= fleet.maxAgents) {
        return { ok: false, status: 429, error: "Fleet agent limit reached" };
      }
      return { ok: true, agent: deriveFleetAgent(agentId) };
    }
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  async function closeSession(sessionId: string) {
    const session = sessions.get(sessionId);
    if (!session) return;
    sessions.delete(sessionId);
    if (activeAgentSession.get(session.agentId) === sessionId) {
      activeAgentSession.delete(session.agentId);
      if (session.agentId.startsWith("fleet:")) {
        fleetAgents.delete(session.agentId.slice(6));
      }
    }
    try {
      await session.transport.close();
    } finally {
      session.host.dispose();
    }
  }

  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const session of Array.from(sessions.values())) {
      if (now - session.lastUsedAt > idleTimeoutMs) {
        void closeSession(session.sessionId);
      }
    }
  }, Math.min(60_000, Math.max(1000, idleTimeoutMs)));
  sweeper.unref();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/healthz" && req.method === "GET") {
      return sendJson(res, 200, { ok: true, sessions: sessions.size });
    }
    if (url.pathname === "/sdk-credentials" && req.method === "GET") {
      const auth = authenticate(req);
      if (!auth.ok) return sendJson(res, auth.status, { error: auth.error });
      const creds = auth.agent.credentials;
      if (!creds || !("email" in creds)) {
        return sendJson(res, 404, { error: "SDK credentials unavailable for this agent" });
      }
      if ("autoProvision" in creds) {
        const provisioner = createClient({ url: options.gameUrl, timeoutMs: options.timeoutMs ?? 5000 });
        try {
          const signedIn = await provisioner.signIn(creds.email, creds.password);
          if (!signedIn) {
            const created = await provisioner.signUp(creds.email, creds.username, creds.password);
            if (!created.sessionId) {
              return sendJson(res, 502, { error: created.error ?? "Failed to auto-provision agent account" });
            }
          }
        } catch (error) {
          return sendJson(res, 502, { error: error instanceof Error ? error.message : String(error) });
        } finally {
          provisioner.disconnect();
        }
      }
      return sendJson(res, 200, {
        url: options.gameUrl,
        email: creds.email,
        password: creds.password,
        ...("username" in creds ? { username: creds.username } : {}),
      });
    }
    if (url.pathname !== "/mcp") {
      return sendJson(res, 404, { error: "Not found" });
    }

    const auth = authenticate(req);
    if (!auth.ok) {
      return sendJson(res, auth.status, { error: auth.error });
    }
    const agent = auth.agent;

    const sessionIdHeader = req.headers["mcp-session-id"];
    const sessionId = typeof sessionIdHeader === "string" ? sessionIdHeader : undefined;

    if (req.method === "POST") {
      let body: unknown;
      try {
        body = await readJsonBody(req);
      } catch {
        return sendJson(res, 400, { error: "Invalid JSON body" });
      }

      if (sessionId) {
        const existing = sessions.get(sessionId);
        if (!existing) return sendJson(res, 404, { error: "Unknown MCP session" });
        if (existing.agentId !== agent.id) return sendJson(res, 403, { error: "Forbidden" });
        existing.lastUsedAt = Date.now();
        await existing.transport.handleRequest(req, res, body);
        return;
      }

      if (!isInitializeRequest(body)) {
        return sendJson(res, 400, { error: "Expected initialize request or mcp-session-id header" });
      }

      // Enforce 1:1 active MCP session per agent token to prevent fighting over a save.
      const previousId = activeAgentSession.get(agent.id);
      if (previousId) await closeSession(previousId);

      const host = new GameHost({
        url: options.gameUrl,
        credentials: agent.credentials,
        saveId: agent.saveId,
        timeoutMs: options.timeoutMs,
        maxWaitMs: options.maxWaitMs,
        allowAccountTools: agent.allowAccountTools,
        allowGuildKick: agent.allowGuildKick,
      });
      const mcp = createMcpServer(host);
      let createdId: string | undefined;
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: id => {
          createdId = id;
          sessions.set(id, {
            agentId: agent.id,
            sessionId: id,
            host,
            transport,
            lastUsedAt: Date.now(),
          });
          activeAgentSession.set(agent.id, id);
        },
      });
      transport.onclose = () => {
        if (createdId) void closeSession(createdId);
        else host.dispose();
      };
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
      return;
    }

    if (req.method === "GET" || req.method === "DELETE") {
      if (!sessionId) return sendJson(res, 400, { error: "Missing mcp-session-id header" });
      const existing = sessions.get(sessionId);
      if (!existing) return sendJson(res, 404, { error: "Unknown MCP session" });
      if (existing.agentId !== agent.id) return sendJson(res, 403, { error: "Forbidden" });
      existing.lastUsedAt = Date.now();
      await existing.transport.handleRequest(req, res);
      if (req.method === "DELETE") await closeSession(sessionId);
      return;
    }

    return sendJson(res, 405, { error: "Method not allowed" });
  });

  async function start(): Promise<{ port: number; url: string }> {
    const bindHost = options.host ?? "127.0.0.1";
    const bindPort = options.port ?? 4100;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(bindPort, bindHost, () => {
        server.off("error", reject);
        resolve();
      });
    });
    const addr = server.address() as AddressInfo;
    return { port: addr.port, url: `http://${bindHost}:${addr.port}/mcp` };
  }

  async function stop() {
    clearInterval(sweeper);
    await Promise.all(Array.from(sessions.keys()).map(closeSession));
    if (server.listening) {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }

  return { start, stop, sessionCount: () => sessions.size };
}
