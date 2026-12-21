import path from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { knowledgePrompt, citedSources, knowledgeStatus, loadKnowledgeBlocks, searchKnowledge, callKnowledgeModel, readKnowledge, type KnowledgeBaseConfig } from "../knowledge/client.js";
import type { DeviceRegistry } from "./devices.js";

const questionSchema = z.object({ question: z.string().trim().min(1).max(500) }).strict();

export function registerKnowledgeRoutes(app: FastifyInstance, context: { config?: KnowledgeBaseConfig; owners: WeakMap<FastifyRequest, string>; devices: DeviceRegistry }) {
  const guard = (request: FastifyRequest) => {
    if (!context.devices.has(context.owners.get(request) ?? "")) throw Object.assign(new Error("unauthorized"), { statusCode: 401 });
  };
  let busy = false;
  app.register(async routes => {
    routes.setErrorHandler((error, _request, reply) => {
      const value = error as { statusCode?: number; message?: string; timeout?: boolean };
      if (value.statusCode === 401) return reply.code(401).send({ error: "unauthorized" });
      if (error instanceof z.ZodError || error instanceof SyntaxError) return reply.code(400).send({ error: "invalid_request" });
      if (value.timeout || value.message === "upstream_timeout") return reply.code(504).send({ error: "kb_timeout" });
      return reply.code(500).send({ error: "kb_unavailable" });
    });
    routes.get("/api/kb/status", async request => {
      guard(request);
      return { configured: Boolean(context.config), available: context.config ? await knowledgeStatus(context.config) : false };
    });
    routes.post("/api/kb/ask", { bodyLimit: 16 * 1024 }, async (request, reply) => {
      guard(request);
      if (!context.config) return reply.code(503).send({ error: "kb_not_configured" });
      if (busy) return reply.code(429).send({ error: "kb_busy" });
      busy = true;
      const started = Date.now();
      try {
        const { question } = questionSchema.parse(request.body);
        let results;
        try { results = await searchKnowledge(context.config, question); }
        catch (error) { if ((error as { timeout?: boolean }).timeout) return reply.code(504).send({ error: "kb_timeout" }); return reply.code(502).send({ error: "kb_search_failed" }); }
        if (!results.length) return { answer: "知识库里没有找到相关内容。", sources: [], cited: [], model: context.config.model, elapsedMs: Date.now() - started };
        let blocks;
        try { blocks = await loadKnowledgeBlocks(context.config, results); }
        catch (error) { if ((error as { timeout?: boolean }).timeout) return reply.code(504).send({ error: "kb_timeout" }); return reply.code(502).send({ error: "kb_search_failed" }); }
        if (!blocks.length) return { answer: "知识库里没有找到相关内容。", sources: [], cited: [], model: context.config.model, elapsedMs: Date.now() - started };
        let answer;
        try { answer = await callKnowledgeModel(context.config, knowledgePrompt(question, blocks)); }
        catch (error) { if ((error as { timeout?: boolean }).timeout) return reply.code(504).send({ error: "kb_timeout" }); return reply.code(502).send({ error: "kb_model_failed" }); }
        const cited = citedSources(answer, blocks.length);
        const sources = blocks.map((block, index) => ({ n: index + 1, title: block.title, heading: block.heading, path: block.path, startLine: block.startLine, endLine: block.endLine, excerpt: block.excerpt }));
        return { answer, sources, cited, model: context.config.model, elapsedMs: Date.now() - started };
      } finally { busy = false; }
    });
    routes.get("/api/kb/note", async (request, reply) => {
      guard(request);
      if (!context.config) return reply.code(503).send({ error: "kb_not_configured" });
      const query = z.object({ path: z.string().min(1), start: z.coerce.number().int().min(1), end: z.coerce.number().int().min(1) }).strict().parse(request.query);
      if (!query.path.startsWith(context.config.notePrefix) || query.path.includes("..") || query.end < query.start || query.end - query.start + 1 > 120) return reply.code(403).send({ error: "kb_note_forbidden" });
      try {
        const result = await readKnowledge(context.config, query.path, query.start, query.end);
        return { path: result.path, title: path.basename(query.path).replace(/\.[^.]+$/u, ""), startLine: result.start_line, endLine: result.end_line, text: result.text };
      } catch (error) {
        if ((error as { timeout?: boolean }).timeout) return reply.code(404).send({ error: "kb_note_not_found" });
        return reply.code(404).send({ error: "kb_note_not_found" });
      }
    });
  });
}
