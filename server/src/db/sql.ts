/** Applied on every start. Idempotent. Mirrors schema.ts. */
export const SCHEMA_SQL = `
create table if not exists inboxes (
  owner text primary key,
  note text not null default '',
  delegate_address text,
  delegate_on boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists knocks (
  id text primary key,
  owner text not null,
  payer text not null,
  token text not null,
  message text not null,
  message_hash text not null,
  amount text not null,
  reply_window text not null,
  nonce text not null,
  deposit_address text not null,
  state text not null,
  ip text not null,
  knock_token_hash text not null,
  flow_id text,
  payment_request_id text,
  hsp_status text,
  status_reason text,
  payment_tx text,
  attribution_verified boolean,
  quote_expires_at timestamptz,
  cart_expiry timestamptz not null,
  eip712 jsonb,
  token_total_raw text,
  prepared text,
  payment_mandate_json text,
  reply_by text,
  delivered_at timestamptz,
  reply_text text,
  reply_hash text,
  replied_by text,
  agent_summary text,
  agent_suggestion text,
  agent_draft text,
  reply_candidates jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists knocks_owner_idx on knocks (owner);
create index if not exists knocks_state_idx on knocks (state);
create index if not exists knocks_ip_created_idx on knocks (ip, created_at);
create table if not exists hsp_events (
  id serial primary key,
  knock_id text,
  tool text not null,
  request jsonb,
  response jsonb,
  error text,
  created_at timestamptz not null default now()
);
`;
