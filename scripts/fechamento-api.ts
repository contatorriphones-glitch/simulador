// fechamento-api: substitui o servidor do Replit para o app de fechamento (publicado no GitHub Pages).
// Login do dono (segredo APP_SENHA) com token no cabeçalho Authorization, equipe, histórico das taxas,
// preferências do navegador e tabela de preços. Os dados ficam no Supabase, como antes.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { scryptSync, randomBytes, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const ORIGENS = ["https://contatorriphones-glitch.github.io"];
const SESSAO_MS = 30 * 24 * 3600 * 1000;
const enc = new TextEncoder();

function cors(req: Request) {
  const o = req.headers.get("origin") || "";
  return { "Access-Control-Allow-Origin": ORIGENS.includes(o) ? o : ORIGENS[0], "Access-Control-Allow-Headers": "authorization, content-type, x-client-info, apikey", "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS", "Vary": "Origin" };
}
const senhaApp = () => { const s = Deno.env.get("APP_SENHA") || ""; return s.length >= 8 ? s : null; };
async function hmac(payload: string) {
  const k = await crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", enc.encode("rrprime:dono:" + senhaApp())), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(payload))))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function igual(a: string, b: string) {
  const [x, y] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))]);
  return timingSafeEqual(new Uint8Array(x), new Uint8Array(y));
}
async function novoToken() { const p = `dono.${Date.now() + SESSAO_MS}.${crypto.randomUUID().slice(0, 8)}`; return `${p}.${await hmac(p)}`; }
async function tokenOk(req: Request) {
  if (!senhaApp()) return false;
  const h = req.headers.get("authorization") || ""; const t = h.startsWith("Bearer ") ? h.slice(7) : "";
  const i = t.lastIndexOf("."); if (i < 0) return false;
  const p = t.slice(0, i), partes = p.split(".");
  if (partes[0] !== "dono" || !(Number(partes[1]) > Date.now())) return false;
  return igual(t.slice(i + 1), await hmac(p));
}
// limite de tentativas de senha (por instância)
const erros = new Map<string, { n: number; desde: number }>();
const ipDe = (req: Request) => (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "?";

const hashPin = (pin: string) => { const sal = randomBytes(16).toString("hex"); return `scrypt$${sal}$${scryptSync(pin, sal, 32).toString("hex")}`; };
const pinValido = (p: unknown): p is string => typeof p === "string" && /^\d{4,6}$/.test(p);
const nomeValido = (n: unknown): n is string => typeof n === "string" && n.trim().length >= 2 && n.trim().length <= 40;
const PAPEIS = ["vendedora", "gerente"];

async function lerArquivo(nome: string, padrao: unknown) {
  const { data } = await sb.from("app_dados").select("valor").eq("chave", "arquivo:" + nome).maybeSingle();
  return data?.valor ?? padrao;
}
async function salvar(chave: string, valor: unknown) {
  const { error } = await sb.from("app_dados").upsert({ chave, valor, atualizado_em: new Date().toISOString() }, { onConflict: "chave" });
  if (error) throw new Error(error.message);
}

Deno.serve(async (req: Request) => {
  const H = cors(req);
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...H, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response("ok", { headers: H });
  const url = new URL(req.url);
  const p = url.pathname.replace(/^.*?\/fechamento-api/, "").replace(/^\/api/, "") || "/";
  const m = req.method;
  const corpo = m === "GET" ? {} : await req.json().catch(() => ({}));
  try {
    // ── abertas
    if (p === "/healthz") return json({ ok: true });
    if (p === "/auth/me") return json({ logado: await tokenOk(req), configurado: !!senhaApp() });
    if (p === "/auth/logout") return json({ ok: true });
    if (p === "/auth/login" && m === "POST") {
      const s = senhaApp(); if (!s) return json({ error: "Senha do app ainda não configurada." }, 503);
      const ip = ipDe(req), e = erros.get(ip);
      if (e && Date.now() - e.desde < 15 * 60000 && e.n >= 5) return json({ error: "Muitas tentativas. Espere 15 minutos." }, 429);
      if (typeof corpo.senha !== "string" || !(await igual(corpo.senha, s))) {
        erros.set(ip, e && Date.now() - e.desde < 15 * 60000 ? { n: e.n + 1, desde: e.desde } : { n: 1, desde: Date.now() });
        return json({ error: "Senha incorreta." }, 401);
      }
      erros.delete(ip);
      return json({ ok: true, token: await novoToken() });
    }
    // ── daqui pra baixo só o dono
    if (!(await tokenOk(req))) return json({ error: "login_necessario" }, 401);

    if (p === "/config/historico-taxas") {
      if (m === "GET") {
        const { data, error } = await sb.from("historico_taxas").select("data, registro");
        if (error) throw error;
        return json({ data: (data || []).map((r: any) => r.registro).sort((a: any, b: any) => String(b.data).localeCompare(String(a.data))) });
      }
      const lista = Array.isArray(corpo.data) ? corpo.data.filter((r: any) => r && r.data) : [];
      if (lista.length) {
        const { error } = await sb.from("historico_taxas").upsert(lista.map((r: any) => ({ data: String(r.data), registro: r, atualizado_em: new Date().toISOString() })), { onConflict: "data" });
        if (error) throw error;
      }
      return json({ ok: true });
    }
    if (p === "/config/navegador") {
      if (m === "GET") {
        const { data, error } = await sb.from("app_dados").select("chave, valor").like("chave", "navegador:%");
        if (error) throw error;
        const r: Record<string, string> = {};
        for (const row of data || []) r[String(row.chave).slice(10)] = typeof row.valor === "string" ? row.valor : JSON.stringify(row.valor);
        return json({ data: r });
      }
      if (typeof corpo.chave !== "string" || !corpo.chave || typeof corpo.valor !== "string") return json({ error: "dados inválidos" }, 400);
      await salvar("navegador:" + corpo.chave, corpo.valor);
      return json({ ok: true });
    }
    if (p === "/gestaoclick/config/tabela-precos" || p === "/config/tabela-precos") {
      if (m === "GET") return json({ data: await lerArquivo("tabela_precos.json", { fornecedores: ["Fornecedor 1", "Fornecedor 2", "Fornecedor 3"], modelos: [] }) });
      await salvar("arquivo:tabela_precos.json", corpo.data || {});
      return json({ ok: true });
    }
    // ── equipe
    if (p === "/equipe" && m === "GET") {
      const { data, error } = await sb.from("equipe").select("id,nome,papel,ativo,criado_em,atualizado_em").is("excluido_em", null).order("nome");
      if (error) throw error;
      return json({ equipe: data || [] });
    }
    if (p === "/equipe" && m === "POST") {
      const { nome, papel, pin } = corpo;
      if (!nomeValido(nome)) return json({ error: "Nome precisa ter de 2 a 40 letras." }, 400);
      if (!PAPEIS.includes(papel)) return json({ error: "Escolha vendedora ou gerente." }, 400);
      if (!pinValido(pin)) return json({ error: "O PIN precisa ter de 4 a 6 números." }, 400);
      const { data, error } = await sb.from("equipe").insert({ nome: nome.trim(), papel, pin_hash: hashPin(pin) }).select("id,nome,papel,ativo").single();
      if (error) return json({ error: error.code === "23505" ? "Já existe alguém com esse nome." : "Erro ao cadastrar." }, error.code === "23505" ? 409 : 500);
      return json({ ok: true, usuario: data });
    }
    const me = p.match(/^\/equipe\/([0-9a-f-]{8,})$/);
    if (me && m === "PATCH") {
      const { nome, papel, pin, ativo } = corpo; const mud: Record<string, unknown> = { atualizado_em: new Date().toISOString() };
      if (nome !== undefined) { if (!nomeValido(nome)) return json({ error: "Nome inválido." }, 400); mud.nome = nome.trim(); }
      if (papel !== undefined) { if (!PAPEIS.includes(papel)) return json({ error: "Papel inválido." }, 400); mud.papel = papel; }
      if (pin !== undefined) { if (!pinValido(pin)) return json({ error: "O PIN precisa ter de 4 a 6 números." }, 400); mud.pin_hash = hashPin(pin); }
      if (ativo !== undefined) mud.ativo = !!ativo;
      const { data, error } = await sb.from("equipe").update(mud).eq("id", me[1]).is("excluido_em", null).select("id,nome,papel,ativo").maybeSingle();
      if (error) return json({ error: "Erro ao salvar." }, 500);
      if (!data) return json({ error: "Pessoa não encontrada." }, 404);
      return json({ ok: true, usuario: data });
    }
    if (me && m === "DELETE") {
      const { data, error } = await sb.from("equipe").update({ excluido_em: new Date().toISOString(), ativo: false }).eq("id", me[1]).is("excluido_em", null).select("id").maybeSingle();
      if (error) return json({ error: "Erro ao excluir." }, 500);
      if (!data) return json({ error: "Pessoa não encontrada." }, 404);
      return json({ ok: true });
    }
    return json({ error: "Função ainda não disponível fora do Replit." }, 501);
  } catch (e) {
    return json({ error: (e as Error).message || "Erro" }, 500);
  }
});
