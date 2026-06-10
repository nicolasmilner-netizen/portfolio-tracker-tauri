-- M8 shared portfolios — local mirror of cloud membership.
-- Lets the sidebar show a "shared · N" chip and the share panel show who's in a
-- book, offline. Fully derived from the cloud on each pull (wiped + refilled), so
-- it holds no authoritative state.
CREATE TABLE portfolio_members (
  portfolio_id  TEXT NOT NULL,
  user_id       TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'editor',   -- owner | editor
  email         TEXT,
  joined_at     TEXT,
  PRIMARY KEY (portfolio_id, user_id)
);
CREATE INDEX ix_members_portfolio ON portfolio_members (portfolio_id);
