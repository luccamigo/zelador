import { chmodSync, existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

export type Db = DatabaseSync

// Cada item roda uma única vez, em ordem. Nunca edite uma migração já publicada: crie outra.
const MIGRATIONS: string[] = [
  `
  create table users (
    id integer primary key,
    username text not null unique,
    password_hash text not null,
    created_at integer not null,
    last_login_at integer
  );
  create table role_bindings (
    user_id integer not null references users(id) on delete cascade,
    host_id text not null,
    role text not null check (role in ('admin', 'operator', 'viewer')),
    primary key (user_id, host_id)
  );
  create table sessions (
    id_hash text primary key,
    user_id integer not null references users(id) on delete cascade,
    created_at integer not null,
    expires_at integer not null,
    ip text
  );
  create index sessions_user on sessions(user_id);
  create table audit_events (
    id integer primary key,
    ts integer not null,
    host_id text not null,
    user_id integer,
    username text,
    channel text not null,
    operation text not null,
    target text,
    decision text not null check (decision in ('allow', 'deny', 'error')),
    error text,
    duration_ms integer,
    input_json text
  );
  create index audit_user on audit_events(user_id, id);
  create table terminal_sessions (
    id text primary key,
    user_id integer not null,
    host_id text not null,
    container text not null,
    started_at integer not null,
    ended_at integer,
    transcript_path text not null
  );
  `,
  // Fase 2: confirmações de ações destrutivas ou perigosas.
  `
  create table confirmations (
    id text primary key,
    host_id text not null,
    requested_by integer,
    requested_by_name text not null,
    channel text not null,
    operation text not null,
    input_json text not null,
    action_hash text not null,
    target text,
    summary_json text not null,
    type_to_confirm text not null,
    status text not null check (status in ('pending', 'approved', 'cancelled', 'expired', 'failed')),
    created_at integer not null,
    expires_at integer not null,
    decided_by integer,
    decided_at integer,
    error text
  );
  create index confirmations_status on confirmations(status, created_at);
  `,
  // Fase 3: deploys pelo painel e uploads de código.
  `
  create table deployments (
    id text primary key,
    app text not null,
    status text not null check (status in ('queued', 'building', 'starting', 'healthy', 'failed')),
    reason text not null,
    source_ref text,
    image_tag text,
    requested_by text not null,
    started_at integer not null,
    finished_at integer,
    error text
  );
  create index deployments_app on deployments(app, started_at);
  create table trash_items (
    id integer primary key,
    root text not null,
    original_path text not null,
    trash_path text not null,
    size_bytes integer not null,
    deleted_by text not null,
    deleted_at integer not null,
    expires_at integer not null
  );
  create index trash_root on trash_items(root, deleted_at);
  create table uploads (
    id text primary key,
    user_id integer,
    path text not null,
    size_bytes integer not null,
    created_at integer not null,
    expires_at integer not null
  );
  `,
  // Fase 5: tokens de API (MCP) e resultado das confirmações (para o agente acompanhar).
  `
  create table api_tokens (
    id integer primary key,
    user_id integer not null references users(id) on delete cascade,
    name text not null,
    token_hash text not null unique,
    role_cap text not null check (role_cap in ('admin', 'operator', 'viewer')),
    created_at integer not null,
    last_used_at integer,
    revoked_at integer
  );
  alter table confirmations add column result_json text;
  `,
  // Fase 7: alertas.
  `
  create table alerts (
    key text primary key,
    host_id text not null,
    rule text not null,
    target text,
    severity text not null check (severity in ('critical', 'warning')),
    message text not null,
    status text not null check (status in ('firing', 'resolved')),
    first_seen integer not null,
    last_seen integer not null,
    last_notified integer,
    resolved_at integer
  );
  create index alerts_status on alerts(status, last_seen);
  create table settings (key text primary key, value_json text not null);
  `,
  // Fase 6: vários servidores. No painel: hosts remotos. Em cada nó: códigos de pareamento e tokens de painel.
  `
  create table hosts (
    id text primary key,
    name text not null unique,
    url text not null,
    ca_pem text,
    token text not null,
    status text not null default 'unknown',
    version text,
    last_seen integer,
    last_error text,
    summary_json text,
    created_at integer not null
  );
  create table node_pairing (code_hash text primary key, expires_at integer not null);
  create table node_tokens (
    token_hash text primary key,
    hub_name text not null,
    created_at integer not null,
    last_used_at integer,
    revoked_at integer
  );
  `,
  // Alertas informativos (ex.: imagem com versão nova). O SQLite não altera CHECK: recria a tabela.
  `
  create table alerts_v2 (
    key text primary key,
    host_id text not null,
    rule text not null,
    target text,
    severity text not null check (severity in ('critical', 'warning', 'info')),
    message text not null,
    status text not null check (status in ('firing', 'resolved')),
    first_seen integer not null,
    last_seen integer not null,
    last_notified integer,
    resolved_at integer
  );
  insert into alerts_v2 select key, host_id, rule, target, severity, message, status, first_seen, last_seen, last_notified, resolved_at from alerts;
  drop table alerts;
  alter table alerts_v2 rename to alerts;
  create index alerts_status on alerts(status, last_seen);
  `,
  // Sessões ativas: de onde (navegador) para você reconhecer e encerrar. Índices para a limpeza por idade.
  `
  alter table sessions add column user_agent text;
  create index if not exists audit_events_ts on audit_events(ts);
  create index if not exists terminal_sessions_started on terminal_sessions(started_at);
  `,
  // Histórico das métricas do host: média de 5 min, 30 dias.
  `
  create table metrics_history (
    ts integer primary key,
    cpu real not null,
    mem_used integer not null,
    mem_total integer not null,
    load1 real not null,
    disks_json text not null
  );
  `,
  // Confirmações que dão poder sobre o servidor (compose perigoso etc.): só Admin aprova.
  `
  alter table confirmations add column admin_only integer not null default 0;
  `,
]

export function openDb(file: string): Db {
  const db = new DatabaseSync(file)
  db.exec('pragma journal_mode = wal; pragma foreign_keys = on; pragma busy_timeout = 5000;')
  // Hashes de senha e de token: só o dono lê. O SQLite cria o -wal/-shm com o mesmo modo do banco.
  if (file !== ':memory:') for (const f of [file, `${file}-wal`, `${file}-shm`]) if (existsSync(f)) chmodSync(f, 0o600)
  migrate(db)
  return db
}

function migrate(db: Db) {
  db.exec('create table if not exists schema_migrations (version integer primary key, applied_at integer not null)')
  const applied = new Set(
    (db.prepare('select version from schema_migrations').all() as { version: number }[]).map((r) => r.version),
  )
  MIGRATIONS.forEach((sql, index) => {
    const version = index + 1
    if (applied.has(version)) return
    db.exec('begin')
    try {
      db.exec(sql)
      db.prepare('insert into schema_migrations (version, applied_at) values (?, ?)').run(version, Date.now())
      db.exec('commit')
    } catch (err) {
      db.exec('rollback')
      throw err
    }
  })
}
