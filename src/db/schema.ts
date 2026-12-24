/** Append only: index + 1 is the `user_version` a migration produces. Times are epoch milliseconds. */
export const MIGRATIONS: string[] = [
	`
	CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

	CREATE TABLE users (
		id TEXT PRIMARY KEY,
		username TEXT NOT NULL UNIQUE COLLATE NOCASE,
		password_hash TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);
	CREATE TABLE sessions (
		token_hash TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		created_at INTEGER NOT NULL,
		expires_at INTEGER NOT NULL
	);

	CREATE TABLE connections (
		id TEXT PRIMARY KEY,
		provider TEXT NOT NULL,
		name TEXT NOT NULL,
		config TEXT NOT NULL,
		secrets TEXT NOT NULL,
		enabled INTEGER NOT NULL DEFAULT 1,
		streams TEXT NOT NULL,
		policy_accepted_at INTEGER,
		rate_per_sec REAL NOT NULL,
		daily_limit INTEGER,
		warmup TEXT,
		hook_token TEXT NOT NULL UNIQUE,
		failures INTEGER NOT NULL DEFAULT 0,
		cooldown_until INTEGER,
		last_error TEXT,
		last_error_at INTEGER,
		last_ok_at INTEGER,
		last_event_at INTEGER,
		verified_at INTEGER,
		verify_info TEXT,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);
	-- Reservations: bumped before a send starts, released if the provider refuses it.
	CREATE TABLE usage (
		scope TEXT NOT NULL,
		day TEXT NOT NULL,
		sent INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (scope, day)
	) WITHOUT ROWID;

	CREATE TABLE senders (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		email TEXT NOT NULL UNIQUE COLLATE NOCASE,
		reply_to TEXT,
		signature TEXT NOT NULL DEFAULT '',
		daily_limit INTEGER,
		connection_ids TEXT NOT NULL DEFAULT '[]',
		dns TEXT,
		mailbox TEXT,
		mailbox_cursor TEXT,
		mailbox_checked_at INTEGER,
		mailbox_error TEXT,
		created_at INTEGER NOT NULL
	);

	CREATE TABLE routes (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		position INTEGER NOT NULL,
		enabled INTEGER NOT NULL DEFAULT 1,
		match TEXT NOT NULL,
		strategy TEXT NOT NULL,
		targets TEXT NOT NULL,
		created_at INTEGER NOT NULL
	);

	CREATE TABLE domains (
		domain TEXT PRIMARY KEY,
		has_mx INTEGER,
		provider TEXT NOT NULL,
		checked_at INTEGER NOT NULL
	) WITHOUT ROWID;

	CREATE TABLE contacts (
		id TEXT PRIMARY KEY,
		email TEXT NOT NULL UNIQUE,
		domain TEXT NOT NULL,
		first_name TEXT NOT NULL DEFAULT '',
		last_name TEXT NOT NULL DEFAULT '',
		company TEXT NOT NULL DEFAULT '',
		attrs TEXT NOT NULL DEFAULT '{}',
		status TEXT NOT NULL DEFAULT 'active',
		source TEXT NOT NULL DEFAULT 'manual',
		last_contacted_at INTEGER,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);
	CREATE INDEX contacts_created ON contacts (created_at DESC);
	CREATE INDEX contacts_domain ON contacts (domain);
	CREATE TABLE contact_tags (
		contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
		tag TEXT NOT NULL,
		PRIMARY KEY (contact_id, tag)
	) WITHOUT ROWID;
	CREATE INDEX contact_tags_tag ON contact_tags (tag);

	CREATE TABLE suppressions (
		id TEXT PRIMARY KEY,
		kind TEXT NOT NULL,
		value TEXT NOT NULL,
		reason TEXT NOT NULL,
		source TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		UNIQUE (kind, value)
	);

	CREATE TABLE templates (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		subject TEXT NOT NULL,
		body TEXT NOT NULL,
		format TEXT NOT NULL,
		updated_at INTEGER NOT NULL
	);

	CREATE TABLE campaigns (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		stream TEXT NOT NULL,
		status TEXT NOT NULL DEFAULT 'draft',
		sender_ids TEXT NOT NULL,
		audience TEXT NOT NULL,
		send_window TEXT NOT NULL,
		pacing TEXT NOT NULL,
		tracking TEXT NOT NULL,
		guard TEXT NOT NULL,
		ad_label INTEGER NOT NULL,
		stop_on_reply INTEGER NOT NULL,
		start_at INTEGER,
		steps TEXT NOT NULL,
		next_slot_at INTEGER NOT NULL DEFAULT 0,
		pause_reason TEXT,
		created_at INTEGER NOT NULL,
		launched_at INTEGER,
		completed_at INTEGER
	);
	CREATE TABLE enrollments (
		id TEXT PRIMARY KEY,
		campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
		contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
		status TEXT NOT NULL,
		step_index INTEGER NOT NULL DEFAULT 0,
		next_run_at INTEGER,
		sender_id TEXT,
		connection_id TEXT,
		last_message_id TEXT,
		-- Values from the CSV row this person was confirmed with. They win over the contact's own fields.
		variables TEXT,
		note TEXT,
		updated_at INTEGER NOT NULL,
		UNIQUE (campaign_id, contact_id)
	);
	CREATE INDEX enrollments_due ON enrollments (campaign_id, status, next_run_at);
	CREATE INDEX enrollments_contact ON enrollments (contact_id, status);

	CREATE TABLE messages (
		id TEXT PRIMARY KEY,
		idempotency_key TEXT NOT NULL UNIQUE,
		stream TEXT NOT NULL,
		priority INTEGER NOT NULL,
		status TEXT NOT NULL,
		campaign_id TEXT REFERENCES campaigns(id) ON DELETE SET NULL,
		enrollment_id TEXT,
		step_id TEXT,
		variant_id TEXT,
		contact_id TEXT,
		sender_id TEXT,
		to_email TEXT NOT NULL,
		to_name TEXT,
		to_domain TEXT NOT NULL,
		from_email TEXT NOT NULL,
		from_name TEXT,
		reply_to TEXT,
		subject TEXT NOT NULL,
		html TEXT,
		text TEXT NOT NULL,
		headers TEXT NOT NULL DEFAULT '{}',
		tags TEXT NOT NULL DEFAULT '[]',
		attachments TEXT,
		send_at INTEGER NOT NULL,
		attempts INTEGER NOT NULL DEFAULT 0,
		pinned_connection_id TEXT,
		batch_id TEXT,
		connection_id TEXT,
		provider_message_id TEXT,
		rfc_message_id TEXT,
		error TEXT,
		hold_reason TEXT,
		worker_id TEXT,
		lease_until INTEGER,
		created_at INTEGER NOT NULL,
		sent_at INTEGER,
		delivered_at INTEGER,
		opened_at INTEGER,
		clicked_at INTEGER,
		replied_at INTEGER,
		closed_at INTEGER
	);
	CREATE INDEX messages_claim ON messages (status, priority DESC, send_at);
	CREATE INDEX messages_created ON messages (created_at DESC);
	CREATE INDEX messages_campaign ON messages (campaign_id, status);
	CREATE INDEX messages_to ON messages (to_email, created_at DESC);
	CREATE INDEX messages_provider ON messages (connection_id, provider_message_id);
	CREATE INDEX messages_rfc ON messages (rfc_message_id);
	CREATE INDEX messages_sent ON messages (sent_at);

	CREATE INDEX messages_sender ON messages (sender_id, status);

	-- Who was in a batch request, in order. A retry must repeat it exactly for the idempotency key to hold.
	CREATE TABLE batches (
		id TEXT PRIMARY KEY,
		connection_id TEXT NOT NULL,
		message_ids TEXT NOT NULL,
		attempts INTEGER NOT NULL DEFAULT 0,
		started_at INTEGER NOT NULL,
		retry_at INTEGER NOT NULL
	);

	-- The row is written before the network call, so a crash leaves evidence that a send may have happened.
	CREATE TABLE attempts (
		id TEXT PRIMARY KEY,
		message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
		connection_id TEXT NOT NULL,
		started_at INTEGER NOT NULL,
		finished_at INTEGER,
		outcome TEXT,
		code TEXT,
		error TEXT,
		trace TEXT
	);
	CREATE INDEX attempts_message ON attempts (message_id, started_at);

	CREATE TABLE events (
		id TEXT PRIMARY KEY,
		dedupe_key TEXT NOT NULL UNIQUE,
		message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
		type TEXT NOT NULL,
		at INTEGER NOT NULL,
		detail TEXT,
		bot INTEGER NOT NULL DEFAULT 0
	);
	CREATE INDEX events_message ON events (message_id, at);
	CREATE INDEX events_type ON events (type, at);

	CREATE TABLE replies (
		id TEXT PRIMARY KEY,
		dedupe_key TEXT NOT NULL UNIQUE,
		message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
		campaign_id TEXT,
		contact_id TEXT,
		from_email TEXT NOT NULL,
		from_name TEXT NOT NULL DEFAULT '',
		subject TEXT NOT NULL,
		text TEXT NOT NULL,
		auto INTEGER NOT NULL DEFAULT 0,
		read INTEGER NOT NULL DEFAULT 0,
		received_at INTEGER NOT NULL
	);
	CREATE INDEX replies_received ON replies (received_at DESC);

	CREATE TABLE api_keys (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		prefix TEXT NOT NULL,
		key_hash TEXT NOT NULL UNIQUE,
		created_at INTEGER NOT NULL,
		last_used_at INTEGER
	);
	`,
	`
	-- Place in the sending line. Set at launch and again on resume.
	ALTER TABLE campaigns ADD COLUMN queued_at INTEGER NOT NULL DEFAULT 0;
	UPDATE campaigns SET queued_at = COALESCE(launched_at, 0);
	`,
];
