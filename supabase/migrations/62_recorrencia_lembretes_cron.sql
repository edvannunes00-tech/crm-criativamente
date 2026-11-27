-- Sistema de lembrete/cobranca/suspensao automatica (pedido do dono, 27/11):
-- lembrete 1 dia antes do vencimento, aviso no dia do vencimento, e aviso
-- quando o site e suspenso por falta de pagamento. A suspensao em si (7 dias
-- de carencia configuravel por empresa, ver carencia_dias_recorrencia) ja
-- existia pro CARTAO (reage ao webhook do Mercado Pago via aplicar_preapproval)
-- -- o que faltava era isso tambem valer pro Pix (que nao tem webhook de
-- "nao pagou", so reage quando o cliente volta no link) e os 3 e-mails, que
-- nao existiam de jeito nenhum.
alter table crm.assinaturas_recorrentes
  add column if not exists lembrete_d1_enviado_para date,
  add column if not exists lembrete_vencimento_enviado_para date,
  add column if not exists aviso_suspensao_enviado_para timestamptz;

-- Varre 1x/dia (chamada pela Edge Function de cron) e aplica pro Pix a MESMA
-- regra que o cartao ja aplica reativamente: passou da proxima_cobranca_em
-- sem o cliente voltar pra gerar/pagar -> inadimplente, com carencia e
-- suspensao automatica do site.
create or replace function crm.recorrencias_processar_vencidas()
returns void
language plpgsql
security definer
set search_path to 'crm', 'public'
as $$
declare r record; car integer; nova_carencia timestamptz;
begin
  for r in
    select * from crm.assinaturas_recorrentes
    where metodo_escolhido = 'pix'
      and status_financeiro in ('ativo', 'aguardando_pagamento')
      and proxima_cobranca_em is not null
      and proxima_cobranca_em < now() - interval '1 day' -- tolerancia de 1 dia pro fuso/processamento
  loop
    car := crm.carencia_dias_recorrencia(r.empresa_id);
    nova_carencia := coalesce(r.carencia_ate, r.proxima_cobranca_em + make_interval(days => car));
    update crm.assinaturas_recorrentes set
      status_financeiro = 'inadimplente',
      carencia_ate = nova_carencia,
      site_status = case when not site_status_manual then crm.site_status_automatico('inadimplente', nova_carencia) else site_status end,
      updated_at = now()
    where id = r.id;
    insert into crm.atividades (empresa_id, contrato_id, contato_id, tipo, titulo, metadata)
    values (r.empresa_id, r.contrato_id, r.contato_id, 'recorrencia_inadimplente',
      'Mensalidade (Pix) não gerada/paga no prazo — recorrência marcada como inadimplente',
      jsonb_build_object('proxima_cobranca_em', r.proxima_cobranca_em));
  end loop;

  -- Reconciliacao de seguranca: corrige o site_status de qualquer assinatura
  -- viva que tenha divergido da regra automatica (ex.: um webhook que nunca
  -- chegou) -- nunca deixa o site aceso ou apagado por inercia.
  update crm.assinaturas_recorrentes
  set site_status = crm.site_status_automatico(status_financeiro, carencia_ate), updated_at = now()
  where not site_status_manual
    and status_financeiro <> 'encerrado'
    and site_status is distinct from crm.site_status_automatico(status_financeiro, carencia_ate);
end;
$$;

-- Lista o que precisa de e-mail HOJE (fuso America/Sao_Paulo). So' LEITURA
-- (mais o filtro pelas colunas de controle acima) -- quem manda o e-mail e
-- marca como enviado e' sempre a Edge Function, nunca esta funcao sozinha.
create or replace function crm.recorrencias_pendentes_lembrete()
returns table (
  assinatura_id uuid, contrato_id uuid, contato_id uuid, empresa_id uuid,
  tipo text, valor numeric, periodicidade text, metodo text, proxima_cobranca_em timestamptz
)
language sql
stable
security definer
set search_path to 'crm', 'public'
as $$
  select id, contrato_id, contato_id, empresa_id, 'd1'::text, valor, periodicidade, metodo_escolhido, proxima_cobranca_em
  from crm.assinaturas_recorrentes
  where status_financeiro in ('ativo','aguardando_pagamento')
    and proxima_cobranca_em is not null
    and (proxima_cobranca_em at time zone 'America/Sao_Paulo')::date = ((now() at time zone 'America/Sao_Paulo')::date + 1)
    and lembrete_d1_enviado_para is distinct from ((now() at time zone 'America/Sao_Paulo')::date + 1)
  union all
  select id, contrato_id, contato_id, empresa_id, 'vencimento'::text, valor, periodicidade, metodo_escolhido, proxima_cobranca_em
  from crm.assinaturas_recorrentes
  where status_financeiro in ('ativo','aguardando_pagamento','inadimplente')
    and proxima_cobranca_em is not null
    and (proxima_cobranca_em at time zone 'America/Sao_Paulo')::date = (now() at time zone 'America/Sao_Paulo')::date
    and lembrete_vencimento_enviado_para is distinct from (now() at time zone 'America/Sao_Paulo')::date
  union all
  select id, contrato_id, contato_id, empresa_id, 'suspensao'::text, valor, periodicidade, metodo_escolhido, proxima_cobranca_em
  from crm.assinaturas_recorrentes
  where status_financeiro = 'inadimplente' and site_status = 'suspenso' and carencia_ate is not null
    and aviso_suspensao_enviado_para is distinct from carencia_ate;
$$;

create or replace function crm.recorrencia_marcar_lembrete_enviado(p_assinatura_id uuid, p_tipo text)
returns void
language plpgsql
security definer
set search_path to 'crm', 'public'
as $$
begin
  if p_tipo = 'd1' then
    update crm.assinaturas_recorrentes set lembrete_d1_enviado_para = ((now() at time zone 'America/Sao_Paulo')::date + 1) where id = p_assinatura_id;
  elsif p_tipo = 'vencimento' then
    update crm.assinaturas_recorrentes set lembrete_vencimento_enviado_para = (now() at time zone 'America/Sao_Paulo')::date where id = p_assinatura_id;
  elsif p_tipo = 'suspensao' then
    update crm.assinaturas_recorrentes a set aviso_suspensao_enviado_para = a.carencia_ate where a.id = p_assinatura_id;
  else
    raise exception 'tipo_invalido';
  end if;
end;
$$;

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 09:00 em America/Sao_Paulo = 12:00 UTC (Brasil nao usa mais horario de
-- verao). A Edge Function nao recebe nem confia em nada do corpo da
-- requisicao -- so' varre o banco e age, entao nao precisa de segredo extra
-- pra proteger a chamada (mesmo padrao ja usado por mercadopago-webhook e
-- recorrencia-checkout: publica, mas sem superficie de ataque real).
select cron.schedule(
  'recorrencia-lembretes-diario',
  '0 12 * * *',
  $$
  select net.http_post(
    url := 'https://wdhioclskicixdhkolce.supabase.co/functions/v1/recorrencia-lembretes-cron',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{}'::jsonb
  );
  $$
);
