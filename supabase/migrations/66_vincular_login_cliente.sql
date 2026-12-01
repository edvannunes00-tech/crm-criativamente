-- Bug real (01/12), achado pelo dono testando o botão "Convidar p/ Área do
-- Cliente": service_role só tem SELECT em crm.contatos (nenhum UPDATE/INSERT
-- concedido) -- o convite saiu normal (Supabase Auth), mas o passo seguinte
-- (vincular contatos.auth_user_id) falhou com "permission denied for table
-- contatos" direto na tabela via client admin. Em vez de conceder UPDATE a
-- service_role (abriria escrita direta na tabela pra fora de RLS em geral),
-- uma função SECURITY DEFINER estreita, só pra este vínculo específico.
create or replace function crm.vincular_login_cliente(p_contato_id uuid, p_auth_user_id uuid)
returns void
language sql
security definer
set search_path = 'crm', 'public'
as $$
  update crm.contatos set auth_user_id = p_auth_user_id where id = p_contato_id;
$$;
revoke all on function crm.vincular_login_cliente(uuid, uuid) from public, authenticated;
grant execute on function crm.vincular_login_cliente(uuid, uuid) to service_role;
