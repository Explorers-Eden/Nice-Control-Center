-- Discord support tickets, tags and moderation, run by the panel's own Discord bot (panel 1.100.0).

CREATE TABLE support_categories (
    id                  SERIAL PRIMARY KEY,
    name                TEXT NOT NULL,
    emoji               TEXT NOT NULL DEFAULT '',
    description         TEXT NOT NULL DEFAULT '',
    discord_category_id TEXT NOT NULL DEFAULT '',
    staff_role_ids      TEXT[] NOT NULL DEFAULT '{}',
    channel_name        TEXT NOT NULL DEFAULT '{category}-{number}',
    opening_message     TEXT NOT NULL DEFAULT '',
    -- [{label, style: short|long, required, placeholder}], at most 5
    questions           JSONB NOT NULL DEFAULT '[]',
    sort                INT NOT NULL DEFAULT 0,
    enabled             BOOLEAN NOT NULL DEFAULT TRUE,
    source              TEXT NOT NULL DEFAULT 'panel',
    source_id           TEXT
);
CREATE UNIQUE INDEX support_categories_source ON support_categories (source, source_id) WHERE source_id IS NOT NULL;

CREATE TABLE support_tickets (
    id              SERIAL PRIMARY KEY,
    number          INT NOT NULL,
    category_id     INT REFERENCES support_categories (id) ON DELETE SET NULL,
    category_name   TEXT NOT NULL DEFAULT '',
    channel_id      TEXT,
    opener_id       TEXT NOT NULL,
    opener_name     TEXT NOT NULL DEFAULT '',
    opener_avatar   TEXT,
    claimed_by_id   TEXT,
    claimed_by_name TEXT,
    topic           TEXT,
    -- [{question, answer}]
    answers         JSONB NOT NULL DEFAULT '[]',
    status          TEXT NOT NULL DEFAULT 'open',
    opened_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at       TIMESTAMPTZ,
    closed_by       TEXT,
    close_reason    TEXT,
    last_activity   TIMESTAMPTZ NOT NULL DEFAULT now(),
    warned_at       TIMESTAMPTZ,
    added_user_ids  TEXT[] NOT NULL DEFAULT '{}',
    source          TEXT NOT NULL DEFAULT 'panel',
    source_id       TEXT
);
CREATE UNIQUE INDEX support_tickets_source ON support_tickets (source, source_id) WHERE source_id IS NOT NULL;
-- Imported tickets keep their old numbers; new ones continue after the highest.
CREATE UNIQUE INDEX support_tickets_number ON support_tickets (source, number);
CREATE INDEX support_tickets_status ON support_tickets (status, last_activity);
CREATE INDEX support_tickets_channel ON support_tickets (channel_id);
CREATE INDEX support_tickets_opener ON support_tickets (opener_id);

CREATE TABLE support_messages (
    id                 BIGSERIAL PRIMARY KEY,
    ticket_id          INT NOT NULL REFERENCES support_tickets (id) ON DELETE CASCADE,
    discord_message_id TEXT,
    author_id          TEXT NOT NULL DEFAULT '',
    author_name        TEXT NOT NULL DEFAULT '',
    author_avatar      TEXT,
    staff              BOOLEAN NOT NULL DEFAULT FALSE,
    bot                BOOLEAN NOT NULL DEFAULT FALSE,
    panel_user         TEXT,
    content            TEXT NOT NULL DEFAULT '',
    embeds             JSONB NOT NULL DEFAULT '[]',
    -- [{name, url, size, contentType, stored}] stored = file name under the attachments folder
    attachments        JSONB NOT NULL DEFAULT '[]',
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    edited_at          TIMESTAMPTZ,
    deleted            BOOLEAN NOT NULL DEFAULT FALSE,
    tsv                TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', coalesce(author_name, '') || ' ' || coalesce(content, ''))) STORED
);
CREATE UNIQUE INDEX support_messages_discord ON support_messages (discord_message_id) WHERE discord_message_id IS NOT NULL;
CREATE INDEX support_messages_ticket ON support_messages (ticket_id, created_at);
CREATE INDEX support_messages_tsv ON support_messages USING GIN (tsv);

CREATE TABLE support_tags (
    id          SERIAL PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,
    content     TEXT NOT NULL DEFAULT '',
    regex       TEXT,
    auto        BOOLEAN NOT NULL DEFAULT FALSE,
    channel_ids TEXT[] NOT NULL DEFAULT '{}',
    cooldown_s  INT NOT NULL DEFAULT 60,
    uses        INT NOT NULL DEFAULT 0,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE mod_cases (
    id             SERIAL PRIMARY KEY,
    user_id        TEXT NOT NULL,
    user_name      TEXT NOT NULL DEFAULT '',
    type           TEXT NOT NULL,
    reason         TEXT NOT NULL DEFAULT '',
    duration_s     BIGINT,
    expires_at     TIMESTAMPTZ,
    moderator_id   TEXT,
    moderator_name TEXT NOT NULL DEFAULT '',
    panel_user     TEXT,
    source         TEXT NOT NULL DEFAULT 'manual',
    rule           TEXT,
    excerpt        TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    active         BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE INDEX mod_cases_user ON mod_cases (user_id, created_at);
CREATE INDEX mod_cases_expiring ON mod_cases (expires_at) WHERE active AND expires_at IS NOT NULL;

CREATE TABLE mod_log (
    id         BIGSERIAL PRIMARY KEY,
    type       TEXT NOT NULL,
    channel_id TEXT,
    user_id    TEXT,
    user_name  TEXT NOT NULL DEFAULT '',
    actor_id   TEXT,
    actor_name TEXT,
    before     TEXT,
    after      TEXT,
    extra      JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    tsv        TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', coalesce(user_name, '') || ' ' || coalesce(before, '') || ' ' || coalesce(after, ''))) STORED
);
CREATE INDEX mod_log_time ON mod_log (created_at);
CREATE INDEX mod_log_user ON mod_log (user_id, created_at);
CREATE INDEX mod_log_tsv ON mod_log USING GIN (tsv);
