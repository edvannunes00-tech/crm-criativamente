// ============================================================
// Edge Function: recorrencia-lembretes-cron  (publica; chamada 1x/dia por pg_cron)
// ------------------------------------------------------------
// Nao recebe nem confia em NADA do corpo da requisicao -- so varre o banco
// (crm.recorrencias_pendentes_lembrete) e age. Por isso nao precisa de
// segredo extra pra proteger a chamada: mesmo padrao de "publica mas sem
// superficie de ataque real" ja usado em mercadopago-webhook e
// recorrencia-checkout. Pedido do dono (27/11): lembrete 1 dia antes do
// vencimento, aviso no dia, e aviso quando o site e suspenso por falta de
// pagamento (suspensao em si e decidida so no banco, nunca aqui).
// ============================================================
import { createClient } from "jsr:@supabase/supabase-js@2";
import { SITE_URL, templateAviso, enviarResend } from "../_shared/email.ts";

const admin = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { db: { schema: "crm" } });
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

async function decifrarToken(b64: string): Promise<string | null> {
  const chaveB64 = Deno.env.get("LINK_TOKEN_KEY");
  if (!chaveB64) return null;
  const raw = Uint8Array.from(atob(chaveB64), (c) => c.charCodeAt(0));
  const chave = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  const tudo = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: tudo.slice(0, 12) }, chave, tudo.slice(12));
    return new TextDecoder().decode(pt);
  } catch { return null; }
}

function formatarMoeda(v: number): string {
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}
function formatarDataBr(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" });
}

// Texto muda pelo tipo de aviso E pelo metodo (cartao e cobrado sozinho,
// Pix depende do cliente voltar no link pra gerar/pagar).
function conteudoEmail(tipo: string, metodo: string | null, valor: number, dataVencimento: string | null, linkUrl: string | null): { assunto: string; corpo: string } {
  const valorFmt = formatarMoeda(valor);
  const dataFmt = formatarDataBr(dataVencimento);
  const linkHtml = linkUrl ? `<p style="margin-top:16px;"><a href="${linkUrl}" style="color:#0A7A2F;">${metodo === "pix" ? "Gerar e pagar o Pix" : "Acessar minha página de pagamento"}</a></p>` : "";

  if (tipo === "suspensao") {
    return {
      assunto: "Seu site foi suspenso por falta de pagamento",
      corpo: `<p>Sua mensalidade de manutenção (${valorFmt}) não foi confirmada dentro do prazo e, por isso, seu site foi suspenso.</p><p>Para reativar, regularize o pagamento assim que possível.</p>${linkHtml}`,
    };
  }
  if (metodo === "pix") {
    if (tipo === "d1") {
      return {
        assunto: `Sua mensalidade (${valorFmt}) vence amanhã`,
        corpo: `<p>Sua mensalidade de manutenção do site vence amanhã (${dataFmt}).</p><p>Como o pagamento é por Pix, é só voltar no link abaixo pra gerar o código deste mês.</p>${linkHtml}`,
      };
    }
    return {
      assunto: `Sua mensalidade (${valorFmt}) vence hoje`,
      corpo: `<p>Sua mensalidade de manutenção do site vence hoje (${dataFmt}).</p><p>Gere o Pix deste mês no link abaixo para evitar a suspensão do site.</p>${linkHtml}`,
    };
  }
  // cartao
  if (tipo === "d1") {
    return {
      assunto: `Sua mensalidade (${valorFmt}) será cobrada amanhã`,
      corpo: `<p>Sua mensalidade de manutenção do site (${valorFmt}) será cobrada automaticamente amanhã (${dataFmt}) no cartão cadastrado.</p><p>Se quiser conferir ou trocar a forma de pagamento, acesse o link abaixo.</p>${linkHtml}`,
    };
  }
  return {
    assunto: `Sua mensalidade (${valorFmt}) é cobrada hoje`,
    corpo: `<p>Sua mensalidade de manutenção do site (${valorFmt}) é cobrada automaticamente hoje (${dataFmt}) no cartão cadastrado.</p><p>Se quiser conferir ou trocar a forma de pagamento, acesse o link abaixo.</p>${linkHtml}`,
  };
}

async function linkDePagamento(db: ReturnType<typeof admin>, contratoId: string): Promise<string | null> {
  const { data: link } = await db.from("contrato_links").select("token_cifrado")
    .eq("contrato_id", contratoId).in("status", ["ativo", "dados_confirmados", "confirmado"])
    .not("token_cifrado", "is", null).is("excluido_em", null)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!link?.token_cifrado) return null;
  const token = await decifrarToken(link.token_cifrado);
  if (!token) return null;
  return `${SITE_URL}/contrato-publico#t=${token}`;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { status: 200 });
  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("RESEND_FROM_EMAIL");
  if (!apiKey || !from) return new Response(JSON.stringify({ ok: false, motivo: "email_nao_configurado" }), { status: 503 });

  const db = admin();
  try {
    await db.rpc("recorrencias_processar_vencidas");

    const { data: pendentes, error } = await db.rpc("recorrencias_pendentes_lembrete");
    if (error) return new Response(JSON.stringify({ ok: false, motivo: "erro_ao_listar", detalhe: error.message }), { status: 500 });

    let enviados = 0, falhas = 0, semEmail = 0;
    for (const p of (pendentes ?? []) as Row[]) {
      const { data: cliente } = await db.from("contrato_dados_cliente").select("email").eq("contrato_id", p.contrato_id).limit(1).maybeSingle();
      const email = cliente?.email ?? null;
      if (!email) { semEmail++; continue; }

      const linkUrl = await linkDePagamento(db, p.contrato_id);
      const { assunto, corpo } = conteudoEmail(p.tipo, p.metodo, Number(p.valor), p.proxima_cobranca_em, linkUrl);
      const html = templateAviso(assunto, assunto, corpo, linkUrl ? { label: p.metodo === "pix" && p.tipo !== "suspensao" ? "Gerar e pagar o Pix" : "Acessar minha página de pagamento", url: linkUrl } : undefined);

      try {
        const idProvedor = await enviarResend(apiKey, from, email, assunto, html);
        await db.from("emails").insert({
          direction: "outbound", from_email: Deno.env.get("EMAIL_CONTATO") ?? "contato@criativamentedigital.com.br", from_name: "Criativamente",
          is_read: true, received_at: new Date().toISOString(), origem: "cron_recorrencia",
          empresa_id: p.empresa_id, contato_id: p.contato_id, to_email: email, subject: assunto, body_text: corpo.replace(/<[^>]+>/g, " "), provider_message_id: idProvedor,
        });
        await db.rpc("recorrencia_marcar_lembrete_enviado", { p_assinatura_id: p.assinatura_id, p_tipo: p.tipo });
        await db.from("atividades").insert({
          empresa_id: p.empresa_id, contrato_id: p.contrato_id, contato_id: p.contato_id, tipo: "recorrencia_lembrete_" + p.tipo,
          titulo: `Lembrete de cobrança (${p.tipo}) enviado por e-mail`, metadata: { valor: p.valor, metodo: p.metodo },
        });
        enviados++;
      } catch (_e) {
        falhas++;
      }
    }

    return new Response(JSON.stringify({ ok: true, candidatos: (pendentes ?? []).length, enviados, falhas, sem_email: semEmail }), { status: 200, headers: { "Content-Type": "application/json" } });
  } catch (_err) {
    return new Response(JSON.stringify({ ok: false, motivo: "erro_interno" }), { status: 500 });
  }
});
