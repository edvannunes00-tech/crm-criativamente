-- Suporte a reenviar convite sem duplicar: se o convite anterior já criou o
-- usuário no Supabase Auth mas falhou antes de vincular (caso real da
-- Priscila, migration 66), um 2º clique em "Convidar" não pode tentar
-- convidar de novo (inviteUserByEmail falha pra e-mail já cadastrado) -- só
-- vincular o que já existe. service_role não enxerga o schema auth direto
-- (nem deveria, por padrão), daí esta função SECURITY DEFINER estreita.
create or replace function crm.auth_user_id_por_email(p_email text)
returns uuid
language sql
security definer
set search_path = 'crm', 'public'
as $$
  select id from auth.users where email = p_email limit 1;
$$;
revoke all on function crm.auth_user_id_por_email(text) from public, authenticated;
grant execute on function crm.auth_user_id_por_email(text) to service_role;
