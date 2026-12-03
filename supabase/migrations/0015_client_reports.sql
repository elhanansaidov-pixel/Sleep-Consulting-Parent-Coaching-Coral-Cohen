-- 0015_client_reports — failed questionnaire submissions reported by the site (via the site's own
-- /api/report route → client-report function). No personal data: only what failed, where, and the
-- browser family. Additive only.

create table public.client_reports (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  kind       text not null check (kind in ('submit_failed', 'proxy_upstream_failed')),
  code       text check (char_length(code) <= 60),      -- e.g. network, 500, captcha, upstream_timeout
  stage      text check (char_length(stage) <= 30),     -- same_origin | direct | worker
  browser    text check (char_length(browser) <= 60),   -- e.g. "Chrome Android", "Safari iOS", "Instagram in-app"
  online     boolean,
  ip_hash    text
);
create index client_reports_at_idx on public.client_reports (at desc);
alter table public.client_reports enable row level security;
-- written only by the service role (Edge Function); staff can read
create policy client_reports_select on public.client_reports for select to authenticated using (public.is_staff());
grant select on public.client_reports to authenticated;

-- keep 12 months, like the usage log
create or replace function private.purge_old_client_reports()
returns void language sql security definer set search_path = '' as $$
  delete from public.client_reports where at < now() - interval '12 months';
$$;
revoke all on function private.purge_old_client_reports() from public, anon, authenticated;
select cron.schedule('purge-old-client-reports', '35 3 * * *', 'select private.purge_old_client_reports()');
