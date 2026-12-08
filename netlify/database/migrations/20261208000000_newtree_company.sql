CREATE TABLE nt_spaces (
  owner text PRIMARY KEY,
  revision integer NOT NULL DEFAULT 0,
  write_token text NOT NULL DEFAULT ''
);
CREATE TABLE nt_records (
  owner text NOT NULL,
  kind text NOT NULL,
  id text NOT NULL,
  payload text NOT NULL,
  PRIMARY KEY (owner,kind,id)
);
CREATE TABLE nt_operations (
  owner text NOT NULL,
  id text NOT NULL,
  hash text NOT NULL,
  response text NOT NULL,
  actor_id text,
  actor_role text,
  PRIMARY KEY (owner,id)
);
CREATE TABLE nt_uploads (
  owner text NOT NULL,
  token text NOT NULL,
  object_key text NOT NULL,
  meta text NOT NULL,
  digest text NOT NULL,
  status text NOT NULL,
  expires bigint NOT NULL,
  PRIMARY KEY (owner,token)
);
CREATE INDEX nt_uploads_cleanup ON nt_uploads (owner,status,expires);
CREATE TABLE nt_company (
  id integer PRIMARY KEY CHECK (id=1),
  space_owner text NOT NULL,
  setup_identity text NOT NULL,
  created_at text NOT NULL
);
CREATE TABLE nt_staff_users (
  id text PRIMARY KEY,
  username text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin','receiving','driver')),
  active integer NOT NULL CHECK (active IN (0,1)),
  auth_version integer NOT NULL,
  created_at text NOT NULL
);
CREATE TABLE nt_staff_sessions (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES nt_staff_users(id) ON DELETE CASCADE,
  auth_version integer NOT NULL,
  expires bigint NOT NULL
);
CREATE INDEX nt_staff_session_expiry ON nt_staff_sessions (expires);
CREATE TABLE nt_auth_limits (
  key text PRIMARY KEY,
  bucket integer NOT NULL,
  attempts integer NOT NULL
);
