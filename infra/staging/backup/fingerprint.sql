-- What a database holds, one line per thing: two databases with the same lines hold the same data and the same rules.
-- Every row of every table counts, pictures included (their bytes are part of the row). Read by psql -qAtX.
\set ON_ERROR_STOP on
set timezone = 'UTC';
set datestyle = 'ISO, YMD';
set extra_float_digits = 3;
set bytea_output = 'hex';
select format(
  'select %L || count(*) || '' '' || coalesce(md5(string_agg(h, '''' order by h)), ''-'') from (select md5(t::text) as h from %I.%I t) x',
  'table ' || schemaname || '.' || tablename || ' ', schemaname, tablename)
from pg_tables where schemaname in ('public', 'drizzle') order by schemaname, tablename \gexec

select 'pictures ' || kind || ' ' || count(*) || ' bytes ' || sum(octet_length("full") + coalesce(octet_length(thumb), 0) + coalesce(octet_length(raster), 0))
  || ' ' || md5(string_agg(id || encode(sha256("full"), 'hex') || coalesce(encode(sha256(thumb), 'hex'), '-') || coalesce(encode(sha256(raster), 'hex'), '-'), '' order by id))
from photos group by kind order by kind;

select 'forced-rls ' || count(*) || ' ' || md5(string_agg(relname, ',' order by relname))
from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relrowsecurity and relforcerowsecurity;
select 'policies ' || count(*) || ' ' || md5(string_agg(concat_ws('|', tablename, policyname, cmd, roles, qual, with_check), ',' order by tablename, policyname))
from pg_policies where schemaname = 'public';
select 'triggers ' || count(*) || ' ' || md5(string_agg(pg_get_triggerdef(t.oid) || t.tgenabled::text, ',' order by c.relname, t.tgname))
from pg_trigger t join pg_class c on c.oid = t.tgrelid where c.relnamespace = 'public'::regnamespace and not t.tgisinternal;
select 'functions ' || count(*) || ' ' || md5(string_agg(pg_get_functiondef(oid), ',' order by proname, oidvectortypes(proargtypes)))
from pg_proc where pronamespace = 'public'::regnamespace and prokind = 'f';
-- Without brackets and spaces: a restored check comes back with the same words in other brackets.
select 'constraints ' || count(*) || ' ' || md5(string_agg(concat_ws('|', conrelid::regclass, conname, convalidated, translate(pg_get_constraintdef(oid), '() ', '')), ',' order by conrelid::regclass::text, conname))
from pg_constraint where connamespace = 'public'::regnamespace and contype <> 'n';
select 'indexes ' || count(*) || ' ' || md5(string_agg(indexdef, ',' order by indexname)) from pg_indexes where schemaname = 'public';
select 'rights ' || count(*) || ' ' || md5(string_agg(concat_ws('|', table_name, grantee, privilege_type), ',' order by table_name, grantee, privilege_type))
from information_schema.role_table_grants where table_schema = 'public' and grantee = 'tably_app';
