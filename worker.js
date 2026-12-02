// Servidor do site "Repara, Reutiliza, Prolonga" para Cloudflare.
// Faz três coisas: serve os ficheiros do site, guarda no KV o que o admin altera
// (dados, fotos, configuração da IA) e responde aos pedidos de IA usando fornecedores gratuitos.
//
// Ligações (bindings) usadas, definidas no wrangler.jsonc:
//   ASSETS  os ficheiros da pasta public
//   CONTENT o KV onde ficam dados, fotos, configuração, chaves e contadores
//   AI      Workers AI (opcional, é o fornecedor gratuito da Cloudflare)
// Segredo a criar: ADMIN_PASSWORD (a palavra-passe do admin)

const FILES = ["guias", "reparacoes", "oficinas"];
const HDR = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const enc = new TextEncoder();

const DEFAULT_CONFIG = {
  aiEnabled: true,
  limits: { perIpDay: 15, globalDay: 150, maxTokens: 1500 },
  providers: [
    { id: "workers-ai", tipo: "workers-ai", nome: "Cloudflare Workers AI", ativo: true, modelo: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" },
    { id: "gemini", tipo: "gemini", nome: "Google Gemini", ativo: false, modelo: "gemini-2.5-flash-lite" },
    { id: "groq", tipo: "openai", nome: "Groq", ativo: false, modelo: "openai/gpt-oss-120b", url: "https://api.groq.com/openai/v1" },
    { id: "openrouter", tipo: "openai", nome: "OpenRouter (modelos :free)", ativo: false, modelo: "meta-llama/llama-3.3-70b-instruct:free", url: "https://openrouter.ai/api/v1" },
    { id: "custom", tipo: "openai", nome: "Outro (compatível com OpenAI)", ativo: false, modelo: "", url: "" },
  ],
};

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: HDR });
const fail = (msg, status = 400) => json({ erro: msg }, status);

/* ---------- segurança ---------- */
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(msg)));
}
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function passwordOk(env, given) {
  if (!env.ADMIN_PASSWORD) return false;
  return same(await hmac("pw", String(given)), await hmac("pw", env.ADMIN_PASSWORD));
}
async function makeToken(env) {
  const exp = String(Date.now() + 12 * 3600 * 1000);
  return exp + "." + (await hmac(env.ADMIN_PASSWORD, "t:" + exp));
}
async function isAdmin(request, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const m = /^Bearer (\d+)\.([\w-]+)$/.exec(request.headers.get("Authorization") || "");
  if (!m || Date.now() > Number(m[1])) return false;
  return same(m[2], await hmac(env.ADMIN_PASSWORD, "t:" + m[1]));
}
const clientIp = (r) => r.headers.get("CF-Connecting-IP") || "desconhecido";
const dayKey = () => new Date().toISOString().slice(0, 10);

async function count(env, key) {
  return parseInt((await env.CONTENT.get(key)) || "0", 10) || 0;
}
async function bump(env, key, ttl) {
  const n = (await count(env, key)) + 1;
  await env.CONTENT.put(key, String(n), { expirationTtl: ttl });
  return n;
}

/* ---------- configuração ---------- */
async function loadConfig(env) {
  let saved = null;
  try { saved = JSON.parse((await env.CONTENT.get("config")) || "null"); } catch (e) {}
  const cfg = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  if (!saved) return cfg;
  if (typeof saved.aiEnabled === "boolean") cfg.aiEnabled = saved.aiEnabled;
  Object.assign(cfg.limits, saved.limits || {});
  if (Array.isArray(saved.providers)) {
    const out = [];
    saved.providers.forEach((sp) => {
      const base = cfg.providers.find((p) => p.id === sp.id);
      if (base && !out.some((o) => o.id === base.id)) out.push(Object.assign({}, base, sp, { tipo: base.tipo, id: base.id }));
    });
    cfg.providers.forEach((p) => { if (!out.some((o) => o.id === p.id)) out.push(p); });
    cfg.providers = out;
  }
  return cfg;
}
function cleanConfig(input) {
  const cfg = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  const num = (v, lo, hi, d) => { v = Math.round(Number(v)); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
  cfg.aiEnabled = !!input.aiEnabled;
  const l = input.limits || {};
  cfg.limits = { perIpDay: num(l.perIpDay, 0, 1000, 15), globalDay: num(l.globalDay, 0, 5000, 150), maxTokens: num(l.maxTokens, 200, 4000, 1500) };
  const order = [];
  (Array.isArray(input.providers) ? input.providers : []).forEach((sp) => {
    const base = cfg.providers.find((p) => p.id === sp.id);
    if (!base || order.some((o) => o.id === base.id)) return;
    const p = Object.assign({}, base);
    p.ativo = !!sp.ativo;
    p.modelo = String(sp.modelo || "").trim().slice(0, 120);
    if (base.id === "custom") {
      p.nome = String(sp.nome || base.nome).trim().slice(0, 60) || base.nome;
      const u = String(sp.url || "").trim().slice(0, 200);
      p.url = /^https:\/\/[^\s]+$/.test(u) ? u : "";
    } else if (base.tipo === "openai") {
      const u = String(sp.url || "").trim().slice(0, 200);
      p.url = /^https:\/\/[^\s]+$/.test(u) ? u : base.url;
    }
    order.push(p);
  });
  cfg.providers.forEach((p) => { if (!order.some((o) => o.id === p.id)) order.push(p); });
  cfg.providers = order;
  return cfg;
}
async function loadKeys(env) {
  try { return JSON.parse((await env.CONTENT.get("keys")) || "{}") || {}; } catch (e) { return {}; }
}
const usable = (p, keys, env) => p.ativo && p.modelo && (p.tipo === "workers-ai" ? !!env.AI : !!keys[p.id] && (p.tipo !== "openai" || !!p.url));

/* ---------- fornecedores de IA ---------- */
async function callProvider(p, key, prompt, maxTokens, env) {
  const signal = AbortSignal.timeout(25000);
  let text = "";
  if (p.tipo === "workers-ai") {
    const r = await env.AI.run(p.modelo, { messages: [{ role: "user", content: prompt }], max_tokens: maxTokens });
    const v = typeof r === "string" ? r : (r && (r.response !== undefined ? r.response : r.result && r.result.response !== undefined ? r.result.response : r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content));
    text = typeof v === "string" ? v : v != null ? JSON.stringify(v) : "";
  } else if (p.tipo === "gemini") {
    const model = p.modelo.replace(/^models\//, "");
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
      method: "POST", signal,
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: maxTokens } }),
    });
    const raw = await r.text();
    if (!r.ok) throw new Error("HTTP " + r.status + ": " + raw.slice(0, 200).split(key).join("***"));
    const d = JSON.parse(raw);
    text = ((d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || []).map((x) => x.text || "").join("");
  } else {
    const r = await fetch(p.url.replace(/\/+$/, "") + "/chat/completions", {
      method: "POST", signal,
      headers: { "content-type": "application/json", authorization: "Bearer " + key },
      body: JSON.stringify({ model: p.modelo, messages: [{ role: "user", content: prompt }], max_tokens: maxTokens }),
    });
    const raw = await r.text();
    if (!r.ok) throw new Error("HTTP " + r.status + ": " + raw.slice(0, 200).split(key).join("***"));
    const d = JSON.parse(raw);
    text = (d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || "";
  }
  text = String(text).trim();
  if (!text) throw new Error("resposta vazia");
  return text;
}

async function runAi(env, cfg, keys, prompt) {
  const tried = [];
  for (const p of cfg.providers) {
    if (!usable(p, keys, env)) continue;
    try {
      return { text: await callProvider(p, keys[p.id], prompt, cfg.limits.maxTokens, env), provider: p.id };
    } catch (e) {
      tried.push(p.id + ": " + String((e && e.message) || e).slice(0, 160));
    }
  }
  return { error: tried.length ? tried.join(" | ") : "nenhum fornecedor ativo" };
}

/* ---------- dados e fotos ---------- */
function checkFile(name, text) {
  if (text.length > 1500000) throw new Error("O ficheiro é demasiado grande.");
  let a;
  try { a = JSON.parse(text); } catch (e) { throw new Error("JSON inválido: " + e.message); }
  if (!Array.isArray(a)) throw new Error("O ficheiro tem de ser uma lista [ ... ].");
  const ids = new Set();
  a.forEach((x, i) => {
    const n = i + 1;
    if (!x || typeof x !== "object" || Array.isArray(x)) throw new Error("O item " + n + " não é um objeto.");
    if (typeof x.id !== "string" || !x.id) throw new Error("O item " + n + " não tem id.");
    if (ids.has(x.id)) throw new Error("O id \"" + x.id + "\" aparece duas vezes.");
    ids.add(x.id);
    if (name === "guias" && (!x.titulo || !Array.isArray(x.passos))) throw new Error("O guia \"" + x.id + "\" precisa de titulo e de passos.");
    if (name === "reparacoes" && (!x.avaria || !Number.isFinite(Number(x.preco)))) throw new Error("O preço \"" + x.id + "\" precisa de avaria e de preco.");
    if (name === "oficinas" && !x.nome) throw new Error("A oficina \"" + x.id + "\" precisa de nome.");
  });
  return a;
}
const IMG_NAME = /^[a-z0-9][a-z0-9._-]{0,90}\.(jpg|jpeg|png|webp)$/;
const IMG_TYPE = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
function sniffImage(b) {
  const u = new Uint8Array(b);
  if (u[0] === 0xff && u[1] === 0xd8) return "jpg";
  if (u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4e && u[3] === 0x47) return "png";
  if (u[0] === 0x52 && u[1] === 0x49 && u[2] === 0x46 && u[3] === 0x46 && u[8] === 0x57 && u[9] === 0x45) return "webp";
  return "";
}
async function assetText(env, request, name) {
  const r = await env.ASSETS.fetch(new Request(new URL("/data/" + name + ".json", request.url)));
  return r.ok ? await r.text() : "[]";
}

/* ---------- rotas ---------- */
async function api(request, env, url) {
  const route = url.pathname;
  const method = request.method;
  const origin = request.headers.get("Origin");
  if (origin && origin !== url.origin) return fail("Origem não permitida.", 403);

  if (route === "/api/status" && method === "GET") {
    const out = { ok: true, kv: !!env.CONTENT, admin: !!env.ADMIN_PASSWORD, ai: false };
    if (env.CONTENT) {
      const cfg = await loadConfig(env), keys = await loadKeys(env);
      out.ai = cfg.aiEnabled && cfg.providers.some((p) => usable(p, keys, env));
    }
    return json(out);
  }
  if (!env.CONTENT) return fail("O KV não está ligado ao Worker (ver LEIA-ME).", 503);

  if (route === "/api/login" && method === "POST") {
    if (!env.ADMIN_PASSWORD) return fail("Falta criar o segredo ADMIN_PASSWORD no Cloudflare.", 503);
    const ip = clientIp(request);
    const lk = "rl:login:" + ip + ":" + new Date().toISOString().slice(0, 13);
    if ((await count(env, lk)) >= 8) return fail("Demasiadas tentativas. Tenta daqui a uma hora.", 429);
    let b = {};
    try { b = await request.json(); } catch (e) {}
    if (!(await passwordOk(env, (b && b.password) || ""))) {
      await bump(env, lk, 3700);
      return fail("Palavra-passe errada.", 401);
    }
    return json({ token: await makeToken(env) });
  }

  if (route === "/api/ai" && method === "POST") {
    const cfg = await loadConfig(env), keys = await loadKeys(env);
    if (!cfg.aiEnabled || !cfg.providers.some((p) => usable(p, keys, env))) return fail("A IA está desligada.", 503);
    let b = {};
    try { b = await request.json(); } catch (e) {}
    const prompt = String((b && b.prompt) || "").slice(0, 3000);
    if (!prompt) return fail("Pedido inválido.", 400);
    const d = dayKey();
    try {
      const ik = "rl:ip:" + clientIp(request) + ":" + d, gk = "rl:global:" + d;
      const [ni, ng] = await Promise.all([count(env, ik), count(env, gk)]);
      if (ni >= cfg.limits.perIpDay) return fail("Já usaste o limite de pedidos de IA de hoje. Volta amanhã.", 429);
      if (ng >= cfg.limits.globalDay) return fail("A IA atingiu o limite de hoje. Volta amanhã.", 429);
      await Promise.all([bump(env, ik, 172800), bump(env, gk, 172800)]);
    } catch (e) {
      return fail("A IA está indisponível por hoje.", 429);
    }
    const r = await runAi(env, cfg, keys, prompt);
    if (r.error) return fail("A IA não respondeu.", 502);
    return json({ text: r.text, provider: r.provider });
  }

  if (!route.startsWith("/api/admin/")) return fail("Não encontrado.", 404);
  if (!(await isAdmin(request, env))) return fail("Sessão inválida. Entra outra vez.", 401);
  const sub = route.slice(11);

  if (sub === "state" && method === "GET") {
    const cfg = await loadConfig(env), keys = await loadKeys(env);
    const keyInfo = {};
    Object.keys(keys).forEach((id) => { keyInfo[id] = "…" + String(keys[id]).slice(-4); });
    const files = {};
    for (const n of FILES) files[n] = !!(await env.CONTENT.get("data:" + n));
    const list = await env.CONTENT.list({ prefix: "img:", limit: 200 });
    return json({
      config: cfg, keys: keyInfo, hasAiBinding: !!env.AI, files,
      imgs: list.keys.map((k) => k.name.slice(4)),
      usage: { dia: dayKey(), global: await count(env, "rl:global:" + dayKey()) },
    });
  }
  if (sub === "config" && method === "PUT") {
    let b;
    try { b = await request.json(); } catch (e) { return fail("Pedido inválido."); }
    const cfg = cleanConfig(b || {});
    await env.CONTENT.put("config", JSON.stringify(cfg));
    return json({ ok: true, config: cfg });
  }
  if (sub === "key" && method === "PUT") {
    let b;
    try { b = await request.json(); } catch (e) { return fail("Pedido inválido."); }
    const id = String((b && b.id) || "");
    if (!DEFAULT_CONFIG.providers.some((p) => p.id === id && p.tipo !== "workers-ai")) return fail("Fornecedor desconhecido.");
    const key = String((b && b.key) || "").trim();
    if (key.length > 400 || /\s/.test(key)) return fail("Chave inválida.");
    const keys = await loadKeys(env);
    if (key) keys[id] = key; else delete keys[id];
    await env.CONTENT.put("keys", JSON.stringify(keys));
    return json({ ok: true, fim: key ? "…" + key.slice(-4) : "" });
  }
  if (sub === "ai-test" && method === "POST") {
    let b;
    try { b = await request.json(); } catch (e) { return fail("Pedido inválido."); }
    const cfg = await loadConfig(env), keys = await loadKeys(env);
    const p = cfg.providers.find((x) => x.id === (b && b.id));
    if (!p) return fail("Fornecedor desconhecido.");
    if (!p.modelo) return json({ ok: false, erro: "Falta o modelo." });
    if (p.tipo === "workers-ai" && !env.AI) return json({ ok: false, erro: "O Worker não tem a ligação AI (ver LEIA-ME)." });
    if (p.tipo !== "workers-ai" && !keys[p.id]) return json({ ok: false, erro: "Falta a chave." });
    if (p.tipo === "openai" && !p.url) return json({ ok: false, erro: "Falta o endereço da API." });
    try {
      const t = await callProvider(p, keys[p.id], "Responde apenas com a palavra OK.", 60, env);
      return json({ ok: true, texto: t.slice(0, 120) });
    } catch (e) {
      return json({ ok: false, erro: String((e && e.message) || e).slice(0, 300) });
    }
  }
  if (sub === "file") {
    const name = url.searchParams.get("name");
    if (!FILES.includes(name)) return fail("Ficheiro desconhecido.");
    if (method === "GET") {
      const saved = await env.CONTENT.get("data:" + name);
      return json({ name, custom: saved != null, text: saved != null ? saved : await assetText(env, request, name) });
    }
    if (method === "PUT") {
      const text = await request.text();
      try { checkFile(name, text); } catch (e) { return fail(e.message); }
      await env.CONTENT.put("data:" + name, text);
      return json({ ok: true });
    }
    if (method === "DELETE") {
      await env.CONTENT.delete("data:" + name);
      return json({ ok: true });
    }
  }
  if (sub === "img") {
    const name = url.searchParams.get("name") || "";
    if (!IMG_NAME.test(name)) return fail("Nome de foto inválido.");
    if (method === "PUT") {
      const buf = await request.arrayBuffer();
      if (buf.byteLength > 2500000) return fail("Foto demasiado grande (máximo 2,5 MB).");
      const kind = sniffImage(buf);
      if (!kind) return fail("O ficheiro não é uma imagem JPG, PNG ou WebP.");
      await env.CONTENT.put("img:" + name, buf, { metadata: { type: IMG_TYPE[kind === "jpg" ? "jpg" : kind] } });
      return json({ ok: true });
    }
    if (method === "DELETE") {
      await env.CONTENT.delete("img:" + name);
      return json({ ok: true });
    }
  }
  return fail("Não encontrado.", 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;
    try {
      if (p.startsWith("/api/")) return await api(request, env, url);
      if (request.method === "GET" && env.CONTENT) {
        const m = /^\/data\/(guias|reparacoes|oficinas)\.json$/.exec(p);
        if (m) {
          const v = await env.CONTENT.get("data:" + m[1]);
          if (v != null) return new Response(v, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-cache" } });
        }
        const im = /^\/img\/([^/]+)$/.exec(p);
        if (im && IMG_NAME.test(im[1])) {
          const r = await env.CONTENT.getWithMetadata("img:" + im[1], "arrayBuffer");
          if (r.value) return new Response(r.value, { headers: { "content-type": (r.metadata && r.metadata.type) || "image/jpeg", "cache-control": "public, max-age=86400" } });
        }
      }
    } catch (e) {
      if (p.startsWith("/api/")) return fail("Erro no servidor.", 500);
    }
    return env.ASSETS.fetch(request);
  },
};
