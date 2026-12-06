#!/usr/bin/env node
/**
 * STAGE//OS MCP Server (Model Context Protocol via stdio)
 * Conecta agentes (Hermes Agent, Claude Desktop, Cursor, etc.) à API local do STAGE//OS.
 */
const readline = require("readline");
const BASE = process.env.STAGEOS_API || "http://127.0.0.1:4789";

const TOOLS = [
  { name: "get_event_summary", description: "Retorna resumo completo do projeto/evento ativo (saúde, tarefas, finanças, agenda).", inputSchema: { type: "object", properties: {} } },
  { name: "list_tasks", description: "Lista todas as tarefas do evento ativo.", inputSchema: { type: "object", properties: {} } },
  { name: "create_task", description: "Cria uma nova tarefa no evento ativo.", inputSchema: { type: "object", properties: { title: { type: "string" }, priority: { type: "string" }, owners: { type: "array", items: { type: "string" } }, tags: { type: "array", items: { type: "string" } }, dueDate: { type: "string" }, notes: { type: "string" } }, required: ["title"] } },
  { name: "complete_task", description: "Marca uma tarefa como concluída pelo ID.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "add_finance", description: "Registra entrada (+) ou gasto (-) no financeiro do evento.", inputSchema: { type: "object", properties: { desc: { type: "string" }, amount: { type: "number" }, payer: { type: "string" }, category: { type: "string" } }, required: ["desc", "amount"] } },
  { name: "finance_add", description: "Registra entrada (+) ou gasto (-) no financeiro do evento (com categoria, status e vencimento).", inputSchema: { type: "object", properties: { desc: { type: "string" }, amount: { type: "number" }, payer: { type: "string" }, category: { type: "string" }, payStatus: { type: "string" }, dueDate: { type: "string" } }, required: ["desc", "amount"] } },
  { name: "add_note", description: "Cria uma anotação ou ata no evento ativo.", inputSchema: { type: "object", properties: { title: { type: "string" }, content: { type: "string" } }, required: ["title", "content"] } },
  { name: "note_add", description: "Cria uma anotação ou ata no evento ativo.", inputSchema: { type: "object", properties: { title: { type: "string" }, content: { type: "string" }, category: { type: "string" } }, required: ["title", "content"] } },
  { name: "crm_list", description: "Lista todos os contatos do CRM do evento ativo.", inputSchema: { type: "object", properties: {} } },
  { name: "crm_add", description: "Adiciona um novo contato ao CRM do evento ativo.", inputSchema: { type: "object", properties: { name: { type: "string" }, category: { type: "string" }, status: { type: "string" }, email: { type: "string" }, phone: { type: "string" }, company: { type: "string" }, notes: { type: "string" } }, required: ["name"] } },
  { name: "shotgun_sync", description: "Sincroniza eventos, lotes, vendas e compradores da Shotgun Smartboard API para o projeto ativo.", inputSchema: { type: "object", properties: { eventId: { type: "string" } } } }
];

async function callApp(path, method = "GET", body = null) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  });
  return res.json();
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

rl.on("line", async (line) => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return; }
  const { id, method, params } = req;

  try {
    if (method === "initialize") {
      send({ jsonrpc: "2.0", id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "stageos-mcp", version: "1.4.0" } } });
    } else if (method === "tools/list") {
      send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    } else if (method === "tools/call") {
      const name = params?.name;
      const args = params?.arguments || {};
      let data;
      if (name === "get_event_summary") data = await callApp("/summary");
      else data = await callApp("/action", "POST", { action: name, payload: args });
      send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] } });
    } else if (id !== undefined) {
      send({ jsonrpc: "2.0", id, result: {} });
    }
  } catch (err) {
    if (id !== undefined) {
      send({ jsonrpc: "2.0", id, error: { code: -32000, message: err?.message || "Erro MCP" } });
    }
  }
});
