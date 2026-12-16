-- DM engine /cron schedule. Re-runnable. No key is ever typed or printed: the key is generated inside the
-- database, kept in Vault, sent by pg_cron through pg_net, and checked by the engine with dm_cron_key_ok().
-- Remove the job with:  select cron.unschedule('dm-engine-cron');

create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- 1. The key, created once (a re-run keeps the existing one).
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'dm_engine_cron_key', 'DM engine /cron key')
where not exists (select 1 from vault.secrets where name = 'dm_engine_cron_key');

-- 2. The engine asks the database whether a presented key is the right one. The key never leaves the database.
create or replace function public.dm_cron_key_ok(k text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  secret text;
begin
  if k is null or k = '' then
    return false;
  end if;
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'dm_engine_cron_key';
  if secret is null or secret = '' then
    return false;
  end if;
  if length(k) <> length(secret) then
    return false;
  end if;
  return extensions.digest(k, 'sha256') = extensions.digest(secret, 'sha256');
end;
$$;

revoke all on function public.dm_cron_key_ok(text) from public, anon, authenticated;
grant execute on function public.dm_cron_key_ok(text) to service_role;

-- 3. Every 5 minutes: stale claims, the private-reply queue, follow-ups, and the 90-day purge.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'dm-engine-cron') then
    perform cron.unschedule('dm-engine-cron');
  end if;
end;
$$;

select cron.schedule(
  'dm-engine-cron',
  '*/5 * * * *',
  $job$
  select net.http_post(
    url := 'https://mlmdecvfiyizhuwvyptp.supabase.co/functions/v1/ig-dm-webhook/cron',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-key', (select decrypted_secret from vault.decrypted_secrets where name = 'dm_engine_cron_key')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $job$
);
