// ============================================================
// Edge Function: cliente-checkout  (verify_jwt = true; quem chama e' o PROPRIO
// cliente logado na Area do Cliente -- nunca recebe contato_id/contrato_id do
// corpo da requisicao, sempre resolve pelo JWT, igual ao padrao ja' usado nas
// RPCs crm.meu_contato_id()/crm.cliente_minha_area()).
// ------------------------------------------------------------
// acao "config": devolve a Public Key do Mercado Pago (nao e segredo).
// acao "status": devolve as assinaturas do cliente + as faturas, via as RPCs
//   crm.cliente_minha_area() / crm.cliente_minhas_faturas() (RLS do proprio
//   usuario, sem precisar de service_role).
// acao "cadastrar-cartao": cria uma assinatura automatica de verdade
//   (Preapproval do Mercado Pago) numa assinatura JA ATIVA do cliente --
//   diferente de recorrencia-checkout (que so' deixa escolher metodo na
//   PRIMEIRA vez, antes de qualquer pagamento), aqui e' exatamente pra quem
//   ja paga por Pix na mao e quer parar de ter que voltar todo mes. Mesmo
//   bloco de chamada ao Mercado Pago que o fluxo inicial ja usa e' valida,
//   so sem a trava de "recorrencia_ja_existente".
// ============================================================
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const MP_API = "https://api.mercadopago.com";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
}
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { status: 200, headers: CORS_HEADERS });
  try {
    if (req.method !== "POST") return json({ error: "Metodo nao permitido" }, 405);
    let body: Row;
    try { body = await req.json(); } catch { return json({ error: "Corpo invalido" }, 400); }
    const acao = body.acao;
    if (!["config", "status", "cadastrar-cartao"].includes(acao)) {
      return json({ error: "acao deve ser 'config', 'status' ou 'cadastrar-cartao'" }, 400);
    }

    const mpPublicKey = Deno.env.get("MERCADO_PAGO_PUBLIC_KEY");
    if (acao === "config") {
      if (!mpPublicKey) return json({ ok: false, motivo: "pagamento_nao_configurado" });
      return json({ ok: true, publicKey: mpPublicKey });
    }

    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.replace("Bearer ", "");
    const supabaseUser = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: `Bearer ${jwt}` } }, db: { schema: "crm" } },
    );
    const { data: userData, error: userError } = await supabaseUser.auth.getUser();
    if (userError || !userData?.user) return json({ error: "Nao autenticado" }, 401);

    if (acao === "status") {
      const { data: area, error: areaErr } = await supabaseUser.rpc("cliente_minha_area");
      if (areaErr) return json({ ok: false, motivo: "erro_ao_consultar" }, 400);
      const { data: faturas, error: faturasErr } = await supabaseUser.rpc("cliente_minhas_faturas");
      if (faturasErr) return json({ ok: false, motivo: "erro_ao_consultar" }, 400);
      return json({ ok: true, assinaturas: area ?? [], faturas: faturas ?? [] });
    }

    // ---- cadastrar-cartao ----
    const mpToken = Deno.env.get("MERCADO_PAGO_ACCESS_TOKEN");
    if (!mpToken || !mpPublicKey) return json({ ok: false, motivo: "pagamento_nao_configurado" });

    const assinaturaId = body.assinatura_id;
    const periodicidade = body.periodicidade === "anual" ? "anual" : "mensal";
    const formData = body.formData as Row | undefined;
    if (!assinaturaId) return json({ error: "assinatura_id e obrigatorio" }, 400);
    if (!formData?.token) return json({ error: "token do cartao ausente (Payment Brick nao tokenizou)" }, 400);

    // Confirma, com o JWT do PROPRIO cliente (RLS/RPC), que essa assinatura e'
    // realmente dele -- nunca confia no id sozinho.
    const { data: minhas, error: minhasErr } = await supabaseUser.rpc("cliente_minha_area");
    if (minhasErr) return json({ ok: false, motivo: "erro_ao_consultar" }, 400);
    const assinatura = (minhas ?? []).find((a: Row) => a.assinatura_id === assinaturaId);
    if (!assinatura) return json({ ok: false, motivo: "assinatura_nao_encontrada" }, 404);
    if (assinatura.provider_subscription_id) return json({ ok: false, motivo: "cartao_ja_cadastrado" }, 400);

    const valor = Number(periodicidade === "anual" ? assinatura.valor_anual : assinatura.valor);
    if (!valor || valor <= 0) return json({ ok: false, motivo: "valor_nao_configurado" });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { db: { schema: "crm" } });
    const { data: contratoRow } = await admin.from("assinaturas_recorrentes").select("contato_id").eq("id", assinaturaId).maybeSingle();
    const { data: contato } = await admin.from("contatos").select("email").eq("id", contratoRow?.contato_id).maybeSingle();
    if (!contato?.email) return json({ ok: false, motivo: "email_do_cliente_ausente" });

    const resp = await fetch(`${MP_API}/preapproval`, {
      method: "POST",
      headers: { Authorization: `Bearer ${mpToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        reason: `${assinatura.titulo} (${periodicidade})`,
        external_reference: assinaturaId,
        payer_email: contato.email,
        card_token_id: formData.token,
        status: "authorized",
        notification_url: `${Deno.env.get("SUPABASE_URL")}/functions/v1/mercadopago-webhook`,
        auto_recurring: {
          frequency: periodicidade === "anual" ? 12 : 1, frequency_type: "months",
          transaction_amount: valor, currency_id: "BRL",
        },
      }),
    });
    if (!resp.ok) {
      if (Deno.env.get("MERCADO_PAGO_DEBUG") !== "1") return json({ ok: false, motivo: "falha_no_provedor" });
      let d: Row = {}; try { d = await resp.json(); } catch { /* sem corpo */ }
      return json({ ok: false, motivo: "falha_no_provedor", debug: { http: resp.status, message: d.message } });
    }
    const mp = await resp.json();
    if (!mp.id || !mp.status) return json({ ok: false, motivo: "falha_no_provedor" });

    await admin.from("assinaturas_recorrentes").update({
      provider_subscription_id: String(mp.id), status_provedor: String(mp.status ?? ""),
      metodo_escolhido: "cartao", periodicidade, valor,
    }).eq("id", assinaturaId);

    return json({ ok: true, status: mp.status });
  } catch (_err) {
    return json({ ok: false, motivo: "erro_interno" }, 500);
  }
});
