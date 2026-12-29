CREATE TABLE records (
  id text PRIMARY KEY, account_id text NOT NULL, version text NOT NULL, body text NOT NULL
);
CREATE TABLE reviews (
  id text PRIMARY KEY, account_id text NOT NULL, attempt text NOT NULL, reason text NOT NULL
);
CREATE TABLE receipts (
  account_id text, operation text, payload jsonb NOT NULL, result text NOT NULL,
  PRIMARY KEY (account_id, operation)
);
CREATE PUBLICATION powersync FOR TABLE records, reviews;
