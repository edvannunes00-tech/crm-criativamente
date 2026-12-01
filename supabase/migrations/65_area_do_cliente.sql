-- Área do cliente (pedido do dono, 01/12): login separado pra clientes de site
-- (Priscila, Esparta Fit, etc.) verem faturas, trocarem forma de pagamento e
-- assinarem anual -- sem acessar NADA do CRM interno. Reaproveita o mesmo pool
-- de auth.users do staff, mas SEM nenhuma linha em crm.empresa_usuarios (e por
-- isso nenhuma policy de staff libera nada pra esse login). Acesso aos próprios
-- dados é só por RPC SECURITY DEFINER auto-escopada (mesmo padrão já usado em
-- outros projetos desta sessão), nunca por RLS direta nas tabelas internas.

alter table crm.contatos add column if not exists auth_user_id uuid unique references auth.users(id) on delete set null;

create or replace function crm.meu_contato_id()
returns uuid
language sql stable security definer
set search_path = 'crm', 'public'
as $$
  select id from crm.contatos where auth_user_id = auth.uid();
$$;
revoke all on function crm.meu_contato_id() from public;
grant execute on function crm.meu_contato_id() to authenticated;

-- Contratos com assinatura ativa/pendente do cliente logado (nunca recebe id por
-- parâmetro -- sempre resolvido por auth.uid()).
create or replace function crm.cliente_minha_area()
returns table(
  contrato_id uuid, titulo text, assinatura_id uuid, plano text, periodicidade text,
  valor numeric, status_financeiro text, status_provedor text, metodo_escolhido text,
  proxima_cobranca_em timestamptz, ultima_aprovada_em timestamptz, site_status text,
  provider_subscription_id text, valor_anual numeric
)
language sql stable security definer
set search_path = 'crm', 'public'
as $$
  select c.id, c.titulo, a.id, a.plano, a.periodicidade, a.valor, a.status_financeiro,
         a.status_provedor, a.metodo_escolhido, a.proxima_cobranca_em, a.ultima_aprovada_em,
         a.site_status, a.provider_subscription_id,
         (select ci.recorrencia_valor_anual from crm.contrato_itens ci
            where ci.contrato_id = c.id and ci.recorrencia_tipo is not null limit 1)
  from crm.contratos c
  join crm.assinaturas_recorrentes a on a.contrato_id = c.id
  where c.contato_id = crm.meu_contato_id()
    and a.status_financeiro not in ('cancelado', 'encerrado')
  order by a.created_at desc;
$$;
revoke all on function crm.cliente_minha_area() from public;
grant execute on function crm.cliente_minha_area() to authenticated;

-- Histórico de faturas (cartão + Pix) do cliente logado, só dos próprios contratos.
create or replace function crm.cliente_minhas_faturas()
returns table(
  id uuid, metodo text, competencia text, valor numeric, status text,
  status_provedor text, ocorrida_em timestamptz, pago_em timestamptz
)
language sql stable security definer
set search_path = 'crm', 'public'
as $$
  select cr.id, 'cartao', to_char(coalesce(cr.ocorrida_em, cr.created_at), 'YYYY-MM'), cr.valor, cr.status,
         cr.status_provedor, cr.ocorrida_em, case when cr.status = 'aprovada' then cr.ocorrida_em else null end
  from crm.cobrancas_recorrentes cr
  join crm.assinaturas_recorrentes a on a.id = cr.assinatura_id
  join crm.contratos c on c.id = a.contrato_id
  where c.contato_id = crm.meu_contato_id()
  union all
  select p.id, 'pix', p.competencia, p.valor, p.status, p.status_provedor, p.created_at, p.pago_em
  from crm.contrato_pagamentos_avulsos p
  join crm.contratos c on c.id = p.contrato_id
  where c.contato_id = crm.meu_contato_id() and p.tipo = 'recorrencia_pix'
  order by ocorrida_em desc nulls last;
$$;
revoke all on function crm.cliente_minhas_faturas() from public;
grant execute on function crm.cliente_minhas_faturas() to authenticated;
