// ============================================================
// Edge Function: cliente-convidar  (verify_jwt = true; quem chama precisa estar
// autenticado como staff do CRM, com permissao de editar contratos)
// ------------------------------------------------------------
// Convida um CONTATO (cliente, ex: Priscila Lopes) pra Area do Cliente
// (login separado, sem nenhum acesso ao CRM interno -- nunca cria linha em
// crm.empresa_usuarios). Pedido do dono (01/12): o e-mail nativo do Supabase
// Auth (inviteUserByEmail) e' generico/sem marca e nao da pra customizar por
// API (so' pelo Dashboard). Por isso aqui, igual aos demais e-mails do CRM
// (email-enviar, contrato-*), o convite e' gerado via generateLink (cria o
// usuario no Auth e devolve o link, sem mandar e-mail nenhum) e enviado pelo
// MESMO template/Resend compartilhado (_shared/email.ts).
// ============================================================
import { createClient } from "jsr:@supabase/supabase-js@2";
import { SITE_URL, EMAIL_RE, templateAviso, enviarResend } from "./_shared/email.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { status: 200, headers: CORS_HEADERS });

  try {
    if (req.method !== "POST") return jsonResponse({ error: "Metodo nao permitido" }, 405);

    const apiKey = Deno.env.get("RESEND_API_KEY");
    const from = Deno.env.get("RESEND_FROM_EMAIL");
    if (!apiKey || !from) return jsonResponse({ error: "E-mail nao configurado neste ambiente." }, 503);

    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.replace("Bearer ", "");
    const { contato_id } = await req.json();
    if (!contato_id) return jsonResponse({ error: "contato_id e obrigatorio" }, 400);

    const supabaseUser = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: `Bearer ${jwt}` } } },
    );
    const { data: userData, error: userError } = await supabaseUser.auth.getUser();
    if (userError || !userData?.user) return jsonResponse({ error: "Nao autenticado" }, 401);

    const supabaseAdmin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { db: { schema: "crm" } },
    );

    const { data: contato, error: contatoErr } = await supabaseAdmin
      .from("contatos").select("id, nome, email, empresa_id, auth_user_id").eq("id", contato_id).maybeSingle();
    if (contatoErr || !contato) return jsonResponse({ error: "Contato nao encontrado" }, 404);
    if (!contato.email || !EMAIL_RE.test(contato.email)) return jsonResponse({ error: "Este contato nao tem e-mail valido cadastrado." }, 400);

    const { data: podeEditar, error: permError } = await supabaseAdmin.rpc("tem_permissao", {
      p_usuario_id: userData.user.id, p_empresa_id: contato.empresa_id, p_modulo_chave: "contratos", p_acao: "editar",
    });
    if (permError || !podeEditar) return jsonResponse({ error: "Sem permissao para convidar clientes." }, 403);

    if (contato.auth_user_id) {
      return jsonResponse({ error: "Este cliente ja tem acesso a Area do Cliente." }, 409);
    }

    const redirectTo = `${req.headers.get("origin") ?? SITE_URL}/cliente/`;

    // generateLink cria o usuario no Auth (se ainda nao existir) e devolve o
    // link de ativacao SEM mandar nenhum e-mail -- quem manda e' o Resend logo
    // abaixo, com o template da marca. Se um convite anterior ja tinha criado
    // o usuario mas falhou antes de vincular (bug corrigido em 01/12),
    // generateLink reaproveita o mesmo usuario normalmente.
    const { data: linkData, error: linkGenErr } = await supabaseAdmin.auth.admin.generateLink({
      type: "invite",
      email: contato.email,
      options: { redirectTo, data: { tipo: "cliente", nome: contato.nome } },
    });
    if (linkGenErr || !linkData?.user) return jsonResponse({ error: linkGenErr?.message ?? "Nao foi possivel gerar o convite." }, 400);
    const authUserId = linkData.user.id;
    const actionLink = linkData.properties?.action_link;
    if (!actionLink) return jsonResponse({ error: "Convite gerado sem link de ativacao." }, 500);

    const primeiroNome = (contato.nome ?? "").trim().split(/\s+/)[0] || "";
    const corpoHtml = `<p style="margin:0 0 12px;">${primeiroNome ? `Olá, ${primeiroNome}!` : "Olá!"}</p><p style="margin:0 0 12px;">Sua Área do Cliente está pronta. Crie sua senha pra acompanhar suas faturas, trocar a forma de pagamento e falar com a gente — tudo num só lugar.</p>`;
    const html = templateAviso("Sua Área do Cliente está pronta", "Sua Área do Cliente está pronta", corpoHtml, { label: "Criar minha senha", url: actionLink });

    try {
      await enviarResend(apiKey, from, contato.email, "Sua Área do Cliente — Criativamente", html);
    } catch {
      return jsonResponse({ error: "Nao foi possivel enviar o e-mail de convite agora." }, 502);
    }

    // service_role so' tem SELECT em crm.contatos (bug real achado em producao,
    // 01/12: um .update() direto aqui falhava com "permission denied for table
    // contatos") -- usa a funcao SECURITY DEFINER estreita em vez de escrever
    // direto na tabela.
    const { error: vincularErr } = await supabaseAdmin.rpc("vincular_login_cliente", { p_contato_id: contato.id, p_auth_user_id: authUserId });
    if (vincularErr) {
      return jsonResponse({ error: `Convite enviado, mas falhou ao vincular o acesso: ${vincularErr.message}` }, 207);
    }

    return jsonResponse({ success: true, user_id: authUserId }, 200);
  } catch (err) {
    return jsonResponse({ error: String(err) }, 500);
  }
});
