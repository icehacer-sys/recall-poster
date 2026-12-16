-- Recall DM engine tables (dm-webhook/SPEC.md section 5). Safe to run more than once.
-- Service role only: RLS is on with no policies. anon and authenticated have no grants (tables, sequence, function).
-- No message text is stored. A username is stored only for people who messaged us (SPEC 5), so the owner can
-- reply. Leads with no activity for 90 days and events older than 90 days are purged by /cron.
-- Opt-outs (dm_suppress) are kept for good.

create table if not exists public.dm_leads (
  id uuid primary key default gen_random_uuid(),
  campaign_id text not null check (campaign_id ~ '^[a-z0-9_-]{1,40}$'),
  igsid text check (igsid ~ '^[0-9]{5,40}$'),
  comment_id text unique check (comment_id ~ '^[0-9]{5,40}$'),
  media_id text,
  comment_at timestamptz,
  commenter_key text check (commenter_key ~ '^(u:[0-9a-f]{64}|i:[0-9]{5,40})$'),
  username text check (username ~ '^[A-Za-z0-9._]{1,30}$'),
  attempts int not null default 0 check (attempts >= 0),
  source text not null check (source in ('comment', 'dm', 'story', 'ref', 'icebreaker')),
  stage text not null default 'queued',
  variant text,
  follow_retries int not null default 0 check (follow_retries >= 0),
  is_following boolean,
  follow_error text,
  year smallint check (year between 0 and 6),
  needs_human boolean not null default false,
  opted_out boolean not null default false,
  link_sent_at timestamptz,
  link_clicked_at timestamptz,
  voice_sent_at timestamptz,
  followup_due_at timestamptz,
  followup_sent_at timestamptz,
  last_user_message_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Re-runs on a database that has the first version of this table.
alter table public.dm_leads add column if not exists commenter_key text check (commenter_key ~ '^(u:[0-9a-f]{64}|i:[0-9]{5,40})$');
alter table public.dm_leads add column if not exists username text check (username ~ '^[A-Za-z0-9._]{1,30}$');
alter table public.dm_leads add column if not exists attempts int not null default 0 check (attempts >= 0);

comment on table public.dm_leads is
  'Recall DM engine leads. comment_id is unique when present, and so is (campaign_id, media_id, commenter_key). year 0 means not a medical student. username only for people who messaged us. Stages: queued, pending, new, awaiting_follow, checking, link_sent, link_failed, dm_failed, expired, cancelled, opted_out.';

-- One DM-started lead (no comment) per campaign and person. A Meta retry cannot create two.
create unique index if not exists dm_leads_dm_start_key on public.dm_leads (campaign_id, igsid) where comment_id is null;
-- One DM per campaign, person, and post (SPEC 4). Two comments delivered at once cannot both pass.
create unique index if not exists dm_leads_person_post_key on public.dm_leads (campaign_id, media_id, commenter_key) where commenter_key is not null;
create index if not exists dm_leads_igsid_idx on public.dm_leads (igsid, created_at desc);
create index if not exists dm_leads_stage_idx on public.dm_leads (stage, comment_at, created_at);
create index if not exists dm_leads_followup_idx on public.dm_leads (followup_due_at) where followup_sent_at is null and stage = 'link_sent';
create index if not exists dm_leads_warm_idx on public.dm_leads (last_user_message_at desc) where needs_human or year is not null;
create index if not exists dm_leads_updated_idx on public.dm_leads (updated_at);

create table if not exists public.dm_events (
  id bigint generated always as identity primary key,
  lead_id uuid references public.dm_leads (id) on delete cascade,
  campaign_id text not null,
  type text not null,
  variant text,
  ref text unique, -- the Meta message id or comment id: a retried webhook cannot record (or act) twice
  at timestamptz not null default now()
);

comment on table public.dm_events is
  'Recall DM engine funnel events. Types: triggered, queued, expired, private_reply_sent, private_reply_failed, private_reply_unclear, public_reply_sent, replied, follow_pass, follow_fail, follow_error, link_sent, link_unclear, link_clicked, voice_sent, voice_failed, year_tagged, followup_sent, followup_skipped_window, followup_failed, opted_out, and needs_human.';

create index if not exists dm_events_type_at_idx on public.dm_events (type, at);
create index if not exists dm_events_lead_idx on public.dm_events (lead_id);
create index if not exists dm_events_at_idx on public.dm_events (at);

create table if not exists public.dm_suppress (
  igsid text primary key check (igsid ~ '^[0-9]{5,40}$'),
  user_hash text check (user_hash ~ '^[0-9a-f]{64}$'), -- HMAC of the username: the bot's /trigger knows no IGSID
  at timestamptz not null default now()
);
alter table public.dm_suppress add column if not exists user_hash text check (user_hash ~ '^[0-9a-f]{64}$');
create index if not exists dm_suppress_user_hash_idx on public.dm_suppress (user_hash) where user_hash is not null;

comment on table public.dm_suppress is 'Recall DM engine opt-outs (stop, وقف, الغاء). Never purged.';

alter table public.dm_leads enable row level security;
alter table public.dm_events enable row level security;
alter table public.dm_suppress enable row level security;

revoke all on table public.dm_leads, public.dm_events, public.dm_suppress from public, anon, authenticated;
revoke all on sequence public.dm_events_id_seq from public, anon, authenticated;
grant select, insert, update, delete on table public.dm_leads, public.dm_events, public.dm_suppress to service_role;
grant usage, select on sequence public.dm_events_id_seq to service_role;

-- The owner report: distinct leads per campaign, variant, and event type since a time (null = all kept data).
create or replace function public.dm_funnel(since timestamptz)
returns table (campaign_id text, variant text, type text, leads bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select e.campaign_id, coalesce(e.variant, ''), e.type, count(distinct coalesce(e.lead_id::text, e.id::text))
  from public.dm_events e
  where since is null or e.at >= since
  group by e.campaign_id, coalesce(e.variant, ''), e.type;
$$;

revoke all on function public.dm_funnel(timestamptz) from public, anon, authenticated;
grant execute on function public.dm_funnel(timestamptz) to service_role;

-- /cron every 5 minutes: stale claims, the private-reply queue, follow-ups, and the 90-day purge.
-- NOT enabled. First store the same value as the function's CRON_KEY secret in Vault (never paste the key
-- into this file):
--   select vault.create_secret('<the CRON_KEY value>', 'dm_engine_cron_key');
-- then run the block below once (needs the pg_cron and pg_net extensions). Remove it with
--   select cron.unschedule('dm-engine-cron');
--
-- select cron.schedule(
--   'dm-engine-cron',
--   '*/5 * * * *',
--   $$
--   select net.http_post(
--     url := 'https://<project-ref>.supabase.co/functions/v1/ig-dm-webhook/cron',
--     headers := jsonb_build_object(
--       'Content-Type', 'application/json',
--       'x-cron-key', (select decrypted_secret from vault.decrypted_secrets where name = 'dm_engine_cron_key')
--     ),
--     body := '{}'::jsonb,
--     timeout_milliseconds := 60000
--   );
--   $$
-- );
