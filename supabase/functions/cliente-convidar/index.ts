// ============================================================
// Edge Function: cliente-convidar  (verify_jwt = true; quem chama precisa estar
// autenticado como staff do CRM, com permissao de editar contratos)
// ------------------------------------------------------------
// Convida um CONTATO (cliente, ex: Priscila Lopes) pra Area do Cliente
// (login separado, sem nenhum acesso ao CRM interno -- nunca cria linha em
// crm.empresa_usuarios). Dispara o convite oficial do Supabase Auth (e-mail
// real, cliente define a propria senha no primeiro acesso) e, diferente do
// fluxo de convite de STAFF (convidar-usuario), ja vincula
// crm.contatos.auth_user_id na mesma chamada -- nao depende de nenhum
// trigger/metadata pra completar o vinculo depois.
// ============================================================
import { createClient } from "jsr:@supabase/supabase-js@2";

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
    if (!contato.email) return jsonResponse({ error: "Este contato nao tem e-mail cadastrado." }, 400);

    const { data: podeEditar, error: permError } = await supabaseAdmin.rpc("tem_permissao", {
      p_usuario_id: userData.user.id, p_empresa_id: contato.empresa_id, p_modulo_chave: "contratos", p_acao: "editar",
    });
    if (permError || !podeEditar) return jsonResponse({ error: "Sem permissao para convidar clientes." }, 403);

    if (contato.auth_user_id) {
      return jsonResponse({ error: "Este cliente ja tem acesso a Area do Cliente." }, 409);
    }

    // Se um convite anterior já criou o usuário no Auth mas falhou antes de
    // vincular (ex.: bug corrigido em 01/12), não tenta convidar de novo
    // (inviteUserByEmail recusa e-mail já cadastrado) -- só completa o vínculo.
    const { data: userIdExistente } = await supabaseAdmin.rpc("auth_user_id_por_email", { p_email: contato.email });
    let authUserId = userIdExistente ?? null;

    if (!authUserId) {
      const { data: inviteData, error: inviteError } = await supabaseAdmin.auth.admin.inviteUserByEmail(contato.email, {
        data: { tipo: "cliente", nome: contato.nome },
        redirectTo: `${req.headers.get("origin") ?? "https://crm.criativamentedigital.com.br"}/cliente/`,
      });
      if (inviteError) return jsonResponse({ error: inviteError.message }, 400);
      if (!inviteData.user) return jsonResponse({ error: "Convite enviado, mas sem usuario retornado." }, 500);
      authUserId = inviteData.user.id;
    }

    // service_role so' tem SELECT em crm.contatos (bug real achado em producao,
    // 01/12: um .update() direto aqui falhava com "permission denied for table
    // contatos") -- usa a funcao SECURITY DEFINER estreita em vez de escrever
    // direto na tabela.
    const { error: linkErr } = await supabaseAdmin.rpc("vincular_login_cliente", { p_contato_id: contato.id, p_auth_user_id: authUserId });
    if (linkErr) {
      return jsonResponse({ error: `Convite enviado, mas falhou ao vincular o acesso: ${linkErr.message}` }, 207);
    }

    return jsonResponse({ success: true, user_id: authUserId }, 200);
  } catch (err) {
    return jsonResponse({ error: String(err) }, 500);
  }
});
