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
// acao "pix-mes": gera (ou reaproveita, se ja pendente) o Pix do mes atual de
//   uma assinatura Pix do cliente -- equivalente ao "cobrar-pix-mes" de
//   recorrencia-checkout, so que a' area do cliente assumiu esse papel pra
//   quem ja tem Area do Cliente (o link publico redireciona pra ca').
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
    if (!["config", "status", "cadastrar-cartao", "pix-mes"].includes(acao)) {
      return json({ error: "acao deve ser 'config', 'status', 'cadastrar-cartao' ou 'pix-mes'" }, 400);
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

      // Pix do mes atual, por assinatura Pix sem cartao -- contrato_pagamentos_avulsos
      // tem RLS de staff, por isso usa o client admin aqui (so depois de confirmar,
      // acima, que as assinaturas sao mesmo do cliente logado).
      const assinaturas = area ?? [];
      const pixPendentes = assinaturas.filter((a: Row) => a.metodo_escolhido === "pix" && !a.provider_subscription_id);
      if (pixPendentes.length) {
        const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { db: { schema: "crm" } });
        const competenciaAtual = new Date().toISOString().slice(0, 7);
        for (const a of pixPendentes) {
          const { data: pg } = await admin.from("contrato_pagamentos_avulsos").select("id, status, competencia, valor, qr_code, qr_code_base64")
            .eq("assinatura_recorrente_id", a.assinatura_id).eq("competencia", competenciaAtual).order("created_at", { ascending: false }).limit(1).maybeSingle();
          a.pix_mes_atual = pg ?? null;
        }
      }
      return json({ ok: true, assinaturas, faturas: faturas ?? [] });
    }

    // ---- pix-mes ----
    if (acao === "pix-mes") {
      const mpToken = Deno.env.get("MERCADO_PAGO_ACCESS_TOKEN");
      if (!mpToken) return json({ ok: false, motivo: "pagamento_nao_configurado" });
      const assinaturaId = body.assinatura_id;
      if (!assinaturaId) return json({ error: "assinatura_id e obrigatorio" }, 400);

      const { data: minhas, error: minhasErr } = await supabaseUser.rpc("cliente_minha_area");
      if (minhasErr) return json({ ok: false, motivo: "erro_ao_consultar" }, 400);
      const assinatura = (minhas ?? []).find((a: Row) => a.assinatura_id === assinaturaId);
      if (!assinatura) return json({ ok: false, motivo: "assinatura_nao_encontrada" }, 404);
      if (assinatura.metodo_escolhido !== "pix" || assinatura.provider_subscription_id) return json({ ok: false, motivo: "esta_recorrencia_e_por_cartao" }, 400);

      const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { db: { schema: "crm" } });
      const { data: contratoRow } = await admin.from("assinaturas_recorrentes").select("contato_id").eq("id", assinaturaId).maybeSingle();
      const { data: contato } = await admin.from("contatos").select("email").eq("id", contratoRow?.contato_id).maybeSingle();
      if (!contato?.email) return json({ ok: false, motivo: "email_do_cliente_ausente" });

      let pagamento: Row;
      try {
        const { data, error } = await admin.rpc("registrar_cobranca_recorrencia_pix_pendente", { p_assinatura_id: assinaturaId });
        if (error) throw error;
        pagamento = data;
      } catch (e) {
        return json({ ok: false, motivo: "nao_e_possivel_cobrar", detalhe: (e as Error).message }, 400);
      }

      if (pagamento.status === "pendente" && pagamento.qr_code) {
        return json({ ok: true, pagamento: { id: pagamento.id, status: pagamento.status, competencia: pagamento.competencia, valor: Number(pagamento.valor), qr_code: pagamento.qr_code, qr_code_base64: pagamento.qr_code_base64 } });
      }

      const mpResp = await fetch(`${MP_API}/v1/payments`, {
        method: "POST",
        headers: { Authorization: `Bearer ${mpToken}`, "Content-Type": "application/json", "X-Idempotency-Key": pagamento.id },
        body: JSON.stringify({
          transaction_amount: Number(pagamento.valor),
          description: `${assinatura.titulo} — ${pagamento.competencia}`,
          external_reference: pagamento.id,
          notification_url: `${Deno.env.get("SUPABASE_URL")}/functions/v1/mercadopago-webhook`,
          payment_method_id: "pix",
          payer: { email: contato.email },
        }),
      });
      if (!mpResp.ok) return json({ ok: false, motivo: "falha_no_provedor" }, 400);
      const mp = await mpResp.json();
      const qrCode = mp.point_of_interaction?.transaction_data?.qr_code ?? null;
      const qrCodeBase64 = mp.point_of_interaction?.transaction_data?.qr_code_base64 ?? null;
      const statusMapeado = mp.status === "approved" ? "aprovado" : mp.status === "rejected" ? "recusado" : "pendente";
      const { data: atualizado } = await admin.rpc("aplicar_cobranca_recorrencia_pix", {
        p_pagamento_id: pagamento.id, p_status: statusMapeado, p_status_provedor: String(mp.status ?? ""),
        p_provider_payment_id: String(mp.id), p_qr_code: qrCode, p_qr_code_base64: qrCodeBase64, p_pago_em: mp.date_approved ?? null,
      });
      const res = atualizado ?? pagamento;
      return json({ ok: true, pagamento: { id: res.id, status: res.status, competencia: res.competencia, valor: Number(res.valor), qr_code: res.qr_code, qr_code_base64: res.qr_code_base64 } });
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
