# Status do projeto — atualizado em 01/12/2026

## Área do Cliente: ajustes de revisão (popup nativo, histórico oculto, bug da assinatura pulada)

**Pedidos do dono depois de testar**: (1) popup nativo do navegador (`confirm`/`alert`) ao convidar cliente fugia do padrão visual; (2) cobranças/recorrências canceladas deveriam ficar ocultas por padrão, com botão pra reexibir + um resuminho de quantas estão ativas; (3) o contrato da Priscila continuava "aguardando assinatura" mesmo paga.
- **Popup nativo corrigido**: novo `src/lib/confirmModal.js` (`confirmarAcao`/`avisar`), mesmo padrão visual do modal "Convidar Usuário" já existente (`configuracoes.html`) — substituído no fluxo de convite (`recorrenciaUi.js`). Os demais `confirm()`/`prompt()` nativos (cancelar recorrência, reenviar link, marcar site) são um padrão pré-existente no projeto, não mexidos nesta rodada (fora do pedido específico).
- **Canceladas/encerradas ocultas por padrão** (`renderBlocoRecorrencia`, `recorrenciaUi.js`): só mostra as recorrências "vivas"; se houver canceladas, aparece "Ver também N cancelada(s)/encerrada(s)" pra reexibir (estado guardado no próprio elemento, `data-mostrar-canceladas`). Quando há mais de 1 recorrência no total, um painel resumo aparece no topo ("X ativa(s) · Y cancelada(s)").
- **Bug real corrigido (causa raiz do "aguardando assinatura")**: a assinatura eletrônica do contrato (`renderAssinatura`, etapa separada do pagamento — "Falta só isso") só era verificada dentro do caminho "Pix do mês já aprovado". Quando o mês virava antes da pessoa assinar (1ª visita do mês seguinte, ainda sem Pix gerado pro novo mês), a página pulava direto pra "gerar Pix deste mês" e nunca mais pedia a assinatura — por isso o contrato da Priscila ficou travado em "aguardando assinatura" mesmo com a mensalidade de novembro paga. Corrigido: agora a checagem (`status_financeiro === 'ativo' && !assinou_contrato` → mostra a tela de assinatura) roda ANTES de entrar no fluxo específico de Pix/cartão, vale pros dois métodos, não só quando há um Pix do mês aprovado.
- **Ajuste no redirect pra Área do Cliente** (feito mais cedo no mesmo dia): só redireciona quando o contrato JÁ foi assinado (`assinou_contrato`), não só por ter acesso à Área do Cliente — senão esconderia a etapa de assinatura pra sempre de quem ainda não assinou.
- Arquivos: `src/lib/confirmModal.js` (novo), `src/lib/recorrenciaUi.js`, `contrato-publico.html`. Nenhuma migration.
- **E-mail do convite resolvido de vez** (correção do item anterior, pedido do dono "entenda como foi feito nos demais e replique"): o convite não usa mais `inviteUserByEmail` (template nativo do Supabase, sem marca) — agora usa `generateLink` (cria o usuário no Auth e só devolve o link, sem mandar e-mail nenhum) + o MESMO mecanismo já usado em todo o resto do CRM pra e-mail transacional: `_shared/email.ts` (`templateAviso` + `enviarResend`, Resend API), igual a `email-enviar`/`contrato-*`. `cliente-convidar` ganhou sua própria cópia de `_shared/email.ts` (cada Edge Function é publicada isolada). Visual 100% no padrão da marca (fundo escuro, card branco, botão verde-limão `--accent`), igual aos outros e-mails do sistema.



## Popup de confirmação ao escolher Pix

**Pedido do dono**: "quando ela clicar em pix, aparece um popup e o botao seguir e outro pagar com cartao" — reforço a mais sobre a recomendação de cartão (item anterior), sem bloquear o Pix.
- Ao clicar em "Pix" na tela de escolha de método, abre um popup (`abrirPopupConfirmaPix`, `contrato-publico.html`) repetindo a recomendação, com "Seguir com Pix" (segue o fluxo normal) e "Pagar com cartão" (muda pro Brick de cartão). Clicar fora do popup também fecha.
- **Testado localmente** (servidor estático `.claude/launch.json`, função exposta temporariamente em `window` só pra teste e removida antes do commit): os dois botões funcionam — "Seguir com Pix" chama o fluxo de Pix normal, "Pagar com cartão" abre o formulário de cartão.
- Commit `641584c`, já publicado.

## Recomendação de cartão na escolha do método de pagamento recorrente

**Pergunta do dono**: "n tem como ser pix recorrente nao?" — confirmado via documentação oficial do Mercado Pago (busca feita na hora): o produto de assinatura automática (Preapproval) só aceita cartão de crédito ou saldo em conta MP como recorrência de verdade; Pix não está entre os meios recorrentes. Por isso o Pix aqui continua sendo cobrança avulsa mês a mês (cliente precisa voltar ao link todo mês).
- **Pedido seguinte**: "coloca uma mensagem de recomendação para ser cartão e não pix... mas não impeça". Adicionada uma frase explicando isso na tela "Como você prefere pagar?" (`renderEscolhaMetodo`, `contrato-publico.html`), e o botão "Cartão de crédito" ganhou o rótulo "(recomendado)" — Pix continua clicável normalmente, nada foi bloqueado.
- Commit `673c77e`, já publicado (push, deploy automático do Cloudflare Pages).

## Tela de pagamento da recorrência piscando a cada 5s

**Pedido do dono** (com print, logo depois do fix da constraint): "ele aparece o pix mas 3 seg depois atualiza assim [tela de skeleton cinza] verifica se ta gerando novo toda hora ou o que é".

**Investigado e confirmado**: NÃO estava gerando um Pix novo a cada vez (a ação `status` da edge function é só leitura) — era puramente visual. O polling de status (`setTimeout` a cada 5s enquanto aguarda confirmação do Mercado Pago, tanto pro Pix quanto pro cartão) chamava `renderPagamento()` inteiro, que **sempre** zerava a tela pro skeleton cinza antes de buscar o status de novo — o QR code (ou a tela "aguardando confirmação" do cartão) piscava a cada 5 segundos, mesmo sem nenhuma mudança real de estado.
- Corrigido em `contrato-publico.html`: `renderPagamento()` ganhou um parâmetro `silencioso` (usado só internamente pelas chamadas de polling, nunca por clique do usuário) — quando o estado continua o mesmo, nem toca no DOM, só reagenda o próximo tick; só re-renderiza de verdade quando o estado muda de fato (pago, erro real) ou quando é a pessoa quem pede (botão "Verificar novamente"/"Verificar pagamento").
- **Bug colateral corrigido de passagem**: 2 dos 3 `addEventListener('click', renderPagamento)` passavam a função direto como handler — o clique passaria o objeto do evento do mouse como se fosse o novo parâmetro `silencioso` (sempre truthy), quebrando o comportamento do clique manual. Trocado pra `() => renderPagamento()` nos dois.
- Commit `2d77c36`, já publicado (push pro GitHub, deploy automático do Cloudflare Pages). Nenhuma migration.

## Bug real: Pix de recorrência nunca funcionou (desde a migration 60)

**Pedido do dono** (com print): "priscila ta com erro ainda" — tela pública do contrato mostrando "Não foi possível gerar o Pix agora." no passo 6/7 (pagamento da recorrência).

**Causa raiz encontrada**: a migration `60_recorrencia_pix_e_site_status_automatico.sql` criou toda a cobrança de recorrência via Pix (`crm.registrar_cobranca_recorrencia_pix_pendente`, inserindo `tipo='recorrencia_pix'` em `crm.contrato_pagamentos_avulsos`), mas a tabela ainda tinha a constraint original da migration `000a` (fundação), que travava `tipo = 'sinal'` — único valor aceito. **Toda tentativa de gerar Pix de recorrência, de qualquer cliente, falhava desde que essa funcionalidade foi lançada** (constraint violation capturada pelo catch genérico da edge function `recorrencia-checkout`, motivo `nao_e_possivel_cobrar`, sem mensagem mapeada no front — por isso a Priscila via só o erro genérico, sem detalhe nenhum). Confirmado: só a assinatura da Priscila está ativa com método Pix no sistema hoje, então o impacto real era só nela (mas o bug valeria pra qualquer cliente que escolhesse Pix).
- **Corrigido**: migration `63_corrige_constraint_tipo_pagamento_avulso_pix.sql` — a constraint agora aceita `tipo in ('sinal', 'recorrencia_pix')`.
- **Validado direto no banco**: chamei a RPC pra assinatura real da Priscila (`4ed6373e-a8a2-496a-8869-2ec78b7d7b82`) depois do fix — criou a cobrança pendente normalmente (antes, dava o erro de constraint). Isso já deixou uma cobrança `pendente` real (sem QR ainda) pra competência de novembro/2026 — da próxima vez que ela tentar gerar o Pix (ou o cron mensal rodar), o fluxo normal reconhece essa linha pendente e completa a geração do QR na Mercado Pago, sem duplicar.
- Nenhum deploy necessário — o bug era 100% no banco (constraint), a edge function `recorrencia-checkout` não mudou.
- Arquivo: `supabase/migrations/63_corrige_constraint_tipo_pagamento_avulso_pix.sql`.

## Bug real (2º): Pix da Priscila foi aprovado pelo Mercado Pago mas o sistema continuou "aguardando pagamento" — AGUARDANDO APROVAÇÃO

**Pedido do dono** (com print do contrato, 01/12): ela pagou o Pix mas não conseguiu deixar o cartão em recorrência (prefere assim mesmo) e o sistema continua mostrando "Aguardando pagamento".

**Causa raiz confirmada nos logs do Postgres** (projeto Supabase `wdhioclskicixdhkolce`, horário exato 30/11 12:28:44): o webhook do Mercado Pago chegou, confirmou `status: "approved"` direto na API oficial do MP (não confiou no corpo da notificação, igual o código já faz certo), e a função `crm.aplicar_cobranca_recorrencia_pix` começou a aplicar os efeitos (marcar pagamento aprovado, ativar assinatura, registrar `recebimentos`) — mas o `INSERT` em `crm.recebimentos` (sem `oportunidade_id`, porque recorrência não tem oportunidade) disparou a trigger `trg_before_recebimento`, que **assume que todo recebimento tem oportunidade** e lançou `"Recebimento pertence a uma oportunidade de outra empresa (integridade violada)."`. Como tudo roda na mesma transação, o Postgres desfez (rollback) TUDO — inclusive o que já tinha sido confirmado como pago pelo MP. A função da edge `mercadopago-webhook` também tem um bug próprio: `const { data } = await db.rpc(...)` descarta o `error` do RPC, então o erro ficou mudo — o evento foi marcado como "processado" (`resultado: "pagamento_avulso:ok"`) mesmo tendo falhado.
- **Impacto real**: não é só da Priscila — **nenhum pagamento recorrente via Pix jamais conseguiu ser confirmado automaticamente**, desde que essa função existe (cartão recorrente não é afetado, só usa `registrar_cobranca_recorrente`, que não insere em `recebimentos`).
- **Proposta de correção apresentada ao dono, aguardando "pode seguir"**: (1) migration pequena ajustando `trg_before_recebimento` pra não exigir empresa da oportunidade quando `oportunidade_id` é nulo (caso legítimo de recorrência); (2) reprocessar manualmente o pagamento da Priscila (`contrato_pagamentos_avulsos.id = f2501862-0bbc-4997-98f6-833eeb5d71b3`, já confirmado aprovado pelo próprio MP) chamando a mesma RPC já existente, pra ativar a assinatura e lançar o recebimento certo.
- **CORRIGIDO e aplicado** (aprovado pelo dono): migration `64_recebimento_sem_oportunidade_recorrencia.sql` — `recebimentos.oportunidade_id` virou nullable e `trg_before_recebimento` só valida empresa/limite quando há oportunidade de fato. Reprocessado manualmente o pagamento da Priscila chamando a mesma RPC `aplicar_cobranca_recorrencia_pix` (status `aprovado`, mesmo `provider_payment_id` já confirmado pelo MP): assinatura virou `ativo` (`pix_aprovado`, próxima cobrança 01/01/2027), pagamento marcado pago, recebimento de R$ 59,90 lançado no financeiro. Confirmado direto no banco após a correção.

---

Escopo do relatório abaixo (sessão anterior, sobre os Workers Cloudflare dos sites institucionais): a sessão que investigou e corrigiu os builds quebrados no Cloudflare dos sites institucionais/de clientes (repositórios `edvannunes00-tech/Criativamente` e `edvannunes00-tech/kassandra`), **não** o CRM em si (este diretório `crm-criativamente`). Mantido aqui por ser a raiz de trabalho desta sessão.

**Nota**: existe uma sessão paralela (Diego, "Diego (Sites)") trabalhando diretamente no conteúdo dos sites — ela tem seu próprio `docs/status-sessao.md`, separado deste. Cada sessão mantém o resumo do que ela mesma fez; não misturar.

## Visão geral

Os sites institucionais da Criativamente Digital e dos clientes (Kassandra Stefanye / Aurora Concept, nail-master, Priscila Lopes, Espartabjj, etc.) são servidos por **três Workers Cloudflare distintos**, dois deles ligados ao mesmo GitHub repo:

- **`criativamente`** (Worker) ← repo `edvannunes00-tech/Criativamente` — domínios `criativamentedigital.com.br` / `www.`
- **`crm`** (Worker) ← mesmo repo `Criativamente`, mas **sem nenhum domínio customizado** — parece órfão/não usado, não investigado a fundo
- **`kassandra`** (Worker) ← repo **separado**, `edvannunes00-tech/kassandra` — domínios `kassandrastefanye.com.br` / `www.`

Essa dualidade (conteúdo da Kassandra existindo tanto dentro de `Criativamente/kassandra/` quanto no repo próprio `kassandra`, divergentes) foi a causa de um fix de link ter sido aplicado no lugar errado hoje — ver "Decisões e combinados importantes".

## Concluído

### Diagnóstico do build quebrado
- Os Workers `criativamente` e `kassandra` estavam com **"Falha na última build" desde 23/10/2026** — todo commit feito desde então nunca foi ao ar, apesar de aparecer normalmente no GitHub.
- Causa: os dois repos são projetos Cloudflare Pages "clássicos" (têm `functions/_middleware.js`, convenção de Pages Functions), mas o deploy configurado nos Workers Builds é `npx wrangler deploy` (Workers puro). O Wrangler recusa migrar isso automaticamente: `"This project has a 'functions' directory ... Automatic configuration cannot migrate Pages Functions to Workers yet"`.
- Confirmado o impacto real: a troca de link do Aurora Concept (Instagram → agenda online) e a página de Política de Privacidade (pro Formulário Instantâneo do Meta) ficaram paradas sem ir ao ar por semanas sem o dono saber.

### Migração Pages Functions → Worker (repo `Criativamente`)
- Criado `wrangler.jsonc` (`assets.directory: "."`, `run_worker_first: true`) + `worker.js` reimplementando a lógica do antigo `functions/_middleware.js` (roteamento por domínio: hoje só `kassandrastefanye.com.br → /kassandra`, mas esse mapeamento é código morto agora — ver riscos).
- `functions/_middleware.js` removido (lógica migrada).
- `.assetsignore` adicionado depois que o primeiro deploy publicou `.git/`, `.gitignore`, `wrangler.jsonc` e `worker.js` como arquivos estáticos (o ambiente de build do Cloudflare não limpa o `.git` do clone).
- **Armadilha descoberta e corrigida**: por padrão, caminhos que já existem como arquivo estático (ex: `/`) nunca chegam a rodar o `worker.js` — o Cloudflare serve o arquivo direto, sem passar pelo Worker. Sem `run_worker_first: true`, nem o roteamento por domínio nem a suspensão (abaixo) funcionavam pra rotas que já existiam como página.
- Testado localmente com `wrangler dev` (roteamento por domínio, suspensão, reativação) antes de cada push.

### Pausa de site por inadimplência (KV)
- Criado KV namespace `SITE_STATUS`, bindado no `wrangler.jsonc` do Worker `criativamente`.
- `worker.js` agora checa `SITE_STATUS[<domínio>]` antes de servir qualquer coisa: sem chave = site normal; `{"suspenso":true,"nome":"..."}` = serve uma página simples "Site temporariamente indisponível, fale com a Criativamente" (status 503) com botão de WhatsApp, em vez do conteúdo.
- Pra pausar/reativar um cliente: `wrangler kv key put/delete --binding=SITE_STATUS <dominio> ...` (ou pelo painel Cloudflare) — **sem precisar de deploy**.
- Testado de ponta a ponta localmente (suspender → 503 com a página certa; reativar → volta a 200 normal; outro domínio não suspenso continua normal).

### Fix do link de agendamento do Aurora Concept (repo `kassandra`, o que está no ar de verdade)
- O commit original (03414b9, feito pela sessão do Diego) mudou `kassandra/index.html` dentro do repo **`Criativamente`** — só que esse não é o conteúdo que serve `kassandrastefanye.com.br`. Foi aplicado no repo errado sem querer, porque os dois repos existem com conteúdo divergente.
- No repo real (`edvannunes00-tech/kassandra`), o botão de agendamento real do Aurora Concept ficava em `auroraconcept/index.html` e apontava pro **Trinks** (`trinks.com/ks-studio`), não pro Instagram como a descrição do commit original dizia.
- Confirmado diretamente com o dono (não só via relay da outra sessão) antes de mexer, já que afeta o fluxo de agendamento real de uma cliente paga. Trocado pra `https://agenda.criativamentedigital.com.br/agendar/auroraconcept`. Deploy confirmado ao vivo.

## Pendente / próximos passos

1. **Consolidar os sites de cliente dentro de um repo só** (`Criativamente`), "um cliente por pasta" — decisão já tomada em conversa com o dono (ver Decisões), ainda não executada. Inclui: migrar o conteúdo real e atualizado do repo `kassandra` pra dentro de `Criativamente/kassandra/` (hoje a cópia lá é a desatualizada), repontar o domínio `kassandrastefanye.com.br` pro Worker `criativamente`, e aposentar o Worker/repo `kassandra` separado.
2. Investigar o Worker `crm` — não tem domínio customizado nenhum, parece não ser usado por nada; não investigado a fundo se pode ser excluído com segurança.
3. Replicar a config de Worker (wrangler.jsonc + worker.js + `run_worker_first`) pro repo `kassandra`, se/quando ele for mantido separado por mais tempo — hoje ele já funciona porque nunca teve `functions/` (sempre foi deployado como asset simples, por isso nunca quebrou como o `Criativamente`).
4. Página de suspensão (KV) foi testada só localmente — ainda não usada em produção pra nenhum cliente real.

## Bloqueado / precisa de decisão do usuário

- Nenhum item bloqueado no momento — a consolidação (item 1 acima) está combinada mas sem data definida ("quando fizer sentido").

## Decisões e combinados importantes

- **Arquitetura de deploy, confirmada com o dono**: consolidar todos os sites de cliente num repo/Worker só (`Criativamente`), não um repo por cliente — menos overhead de manutenção pra sites estáticos simples. Risco aceito e discutido: um erro no `worker.js` compartilhado derruba todos os clientes de uma vez (diferente de um erro de HTML/CSS de um cliente, que só afeta aquele cliente). Mitigação combinada: manter `worker.js` mínimo, testar localmente (dry-run / `wrangler dev`) antes de cada push.
- **Limites reais do Cloudflare pra essa arquitetura** (conferidos na doc oficial, não de memória): 20.000 arquivos por Worker no plano Free (100.000 no pago); 25 MiB por arquivo individual; 100 domínios customizados por zona (não por Worker). Não é motivo pra travar a decisão de consolidar agora — só revisitar se chegar perto desses números.
- **Suspensão de site por inadimplência**: resolvida via Cloudflare KV (não lista fixa no código), justamente pra poder pausar/reativar sem precisar de deploy.
- Qualquer mudança que afete o fluxo real de agendamento de um cliente pago (ex: trocar Trinks por Agenda.Criativamente) exige confirmação direta do dono nesta sessão — não vale confirmação relatada por outra sessão/agente, mesmo que de boa fé.

## Riscos e dívida técnica conhecida

- O mapeamento `DOMAIN_TO_FOLDER` no `worker.js` do repo `Criativamente` (`kassandrastefanye.com.br → /kassandra`) é **código morto hoje** — esse domínio não está apontado pro Worker `criativamente`, e sim pro Worker `kassandra` separado. Só passa a fazer sentido depois da consolidação (item 1 de Pendente).
- Enquanto a consolidação não acontece, **o conteúdo de `Criativamente/kassandra/` e do repo `kassandra` pode continuar divergindo** — qualquer fix de conteúdo da Kassandra/Aurora Concept precisa ser conferido contra o repo `kassandra` (o que está realmente no ar), não contra a cópia dentro de `Criativamente`.
- Este arquivo (`docs/status-sessao.md`) deve ser **atualizado, nunca sobrescrito do zero**, a cada compactação de sessão (hook `PreCompact` global em `~/.claude/settings.json`).

---

## ContasSR (sessão separada, 2026-11-29/30 — sem ligação com o CRM)

**Nota**: pedido explícito do dono ("projeto simples, não conectado com nada do que fizemos"). Só toca este repositório porque a Edge Function de envio de e-mail reaproveita a infraestrutura Supabase já paga deste projeto (`wdhioclskicixdhkolce`) — nenhum código do CRM foi importado. Resumo completo da parte de frontend (app.js/index.html) está em `Criativamente/docs/status-sessao.md`.

- Criada migração `64_contassr_rate_limit_envio_email.sql`: schema `contassr` isolado (nunca `crm`), tabela `envio_rate_limit` (só hash de IP + timestamp, nunca conteúdo de recibo), função `registrar_tentativa_envio` (SECURITY DEFINER), RLS sem nenhuma policy (bloqueia tudo que não for a função).
- Edge Function `contassr-enviar-recibo` (própria, sem import de `_shared/email.ts`): valida payload, chama a função de rate-limit, envia via Resend (reaproveita `RESEND_API_KEY`/`RESEND_FROM_EMAIL` já configurados — nenhum custo/serviço novo), **um e-mail por destinatário** (nunca `to` combinado).
- **Bug crítico corrigido nesta sessão**: o schema `contassr` nunca esteve na lista de schemas expostos do PostgREST deste projeto (só `public, crm, afiliados, treinamento`) — toda chamada `db.rpc()` vinha falhando com `PGRST106`, quebrando 100% dos envios de e-mail do ContasSR desde a criação. Corrigido com nova migração (`contassr_rate_limit_public_wrapper`): função wrapper em `public.contassr_registrar_tentativa_envio` que só repassa pra função real em `contassr` — não mudei a lista de schemas expostos do projeto (evita afetar outras coisas). Confirmado com envio real de teste (`delivered@resend.dev`, retornou `{ok:true, enviados:1}`).
- Edge Function também ganhou `console.error` nos pontos de falha (RPC e Resend) — antes retornava 500 genérico sem nenhum log, o que tornou o diagnóstico do bug acima bem mais lento. Se aparecer outro "erro_interno" no futuro, checar `function_logs` primeiro.
- Função de envio agora também aceita e anexa (via `content_id`/`cid:`) o logo e os 3 ícones (calendário/moedas/pessoas) do template de e-mail, além do PNG do recibo.
