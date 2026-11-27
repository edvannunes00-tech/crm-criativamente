-- Bug real (27/11): o "metodo" (cartao/pix) da recorrencia nunca era guardado,
-- so inferido olhando se provider_subscription_id existia. Uma tentativa de
-- CARTAO que falhava antes de chegar no Mercado Pago (Payment Brick nao
-- tokenizou) ficava com provider_subscription_id nulo pra sempre -- e a
-- pagina publica concluia (errado) que o cliente tinha escolhido Pix,
-- mandando ela pra tela de "Gerar Pix deste mes" sem ter pedido isso.
-- Reportado por um cliente real em 27/11 numa recorrencia mensal.
alter table crm.assinaturas_recorrentes
  add column if not exists metodo_escolhido text check (metodo_escolhido in ('cartao','pix'));

-- Backfill best-effort pros dados existentes (so fica null quando realmente
-- ambiguo: nenhum pagamento Pix gerado e nenhum provider_subscription_id --
-- exatamente o caso das tentativas de cartao travadas antes desta correcao).
update crm.assinaturas_recorrentes a
set metodo_escolhido = 'pix'
where metodo_escolhido is null
  and exists (select 1 from crm.contrato_pagamentos_avulsos p where p.assinatura_recorrente_id = a.id);

update crm.assinaturas_recorrentes
set metodo_escolhido = 'cartao'
where metodo_escolhido is null and provider_subscription_id is not null;

comment on column crm.assinaturas_recorrentes.metodo_escolhido is
  'Metodo que o cliente escolheu ao iniciar (cartao=Preapproval, pix=cobranca avulsa mensal). Guardado explicitamente desde 27/11 -- antes disso o metodo era INFERIDO (errado) por provider_subscription_id, o que confundia uma tentativa de cartao que nunca chegou ao Mercado Pago com uma recorrencia Pix.';
