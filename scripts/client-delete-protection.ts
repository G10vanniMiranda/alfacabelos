/**
 * Database-level protection for persistent client accounts (homologation today; production is a
 * go-live decision). Any DELETE or TRUNCATE on "Client" fails unless the session opted in inside its
 * own transaction with `SET LOCAL alfa.allow_client_delete = 'on'`. Statement-level, so it fires even
 * when no row matches, whatever tool issues the statement (ORM, SQL console, ad-hoc script).
 * The application never deletes clients, so it is unaffected.
 */

export const CLIENT_DELETE_PROTECTION_MARKER = "ALFA_PROTECTED_CLIENTS";

export const CLIENT_DELETE_PROTECTION_SQL: string[] = [
  `CREATE OR REPLACE FUNCTION public.alfa_guard_client_delete() RETURNS trigger
   LANGUAGE plpgsql AS $fn$
   BEGIN
     IF coalesce(current_setting('alfa.allow_client_delete', true), '') <> 'on' THEN
       RAISE EXCEPTION '${CLIENT_DELETE_PROTECTION_MARKER}: % on "Client" is blocked; opt in with SET LOCAL alfa.allow_client_delete = ''on'' inside an approved transaction', TG_OP
         USING ERRCODE = 'insufficient_privilege';
     END IF;
     RETURN NULL;
   END
   $fn$`,
  `DROP TRIGGER IF EXISTS alfa_guard_client_delete ON public."Client"`,
  `CREATE TRIGGER alfa_guard_client_delete BEFORE DELETE ON public."Client" FOR EACH STATEMENT EXECUTE FUNCTION public.alfa_guard_client_delete()`,
  `DROP TRIGGER IF EXISTS alfa_guard_client_truncate ON public."Client"`,
  `CREATE TRIGGER alfa_guard_client_truncate BEFORE TRUNCATE ON public."Client" FOR EACH STATEMENT EXECUTE FUNCTION public.alfa_guard_client_delete()`,
];

export const CLIENT_DELETE_PROTECTION_REMOVE_SQL: string[] = [
  `DROP TRIGGER IF EXISTS alfa_guard_client_delete ON public."Client"`,
  `DROP TRIGGER IF EXISTS alfa_guard_client_truncate ON public."Client"`,
  `DROP FUNCTION IF EXISTS public.alfa_guard_client_delete()`,
];

export const CLIENT_DELETE_PROTECTION_STATUS_SQL = `select count(*)::int as triggers from pg_trigger
  where tgrelid = 'public."Client"'::regclass and tgname in ('alfa_guard_client_delete', 'alfa_guard_client_truncate') and not tgisinternal`;
