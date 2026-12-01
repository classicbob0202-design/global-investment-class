// 테스트용 DB: Node 안에서 도는 PostgreSQL(PGlite)에 Supabase 의 역할과 storage 스키마를 흉내 냅니다.
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');

const setup = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'setup', name), 'utf8');

async function openDb() {
  const pg = new PGlite({ extensions: { pgcrypto } });
  await pg.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema extensions;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid default gen_random_uuid(), bucket_id text, name text, metadata jsonb, unique (bucket_id, name));
    grant usage on schema public to anon, authenticated, service_role;
    -- 새 표와 함수를 일부러 모두 열어 두고, supabase.sql 이 직접 회수하는지 확인합니다.
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  `);
  await pg.exec(setup('supabase.sql'));
  const rpc = async (name, ...args) => {
    const marks = args.map((_, i) => `$${i + 1}`).join(', ');
    const values = args.map((a) => (Array.isArray(a) ? JSON.stringify(a) : a));
    const { rows } = await pg.query(`select public.${name}(${marks}) as r`, values);
    return rows[0].r;
  };
  return { pg, rpc, setup };
}

module.exports = { openDb };
