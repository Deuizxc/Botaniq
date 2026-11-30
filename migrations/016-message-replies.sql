ALTER TABLE task_messages ADD COLUMN IF NOT EXISTS admin_reply TEXT CHECK(admin_reply IS NULL OR length(admin_reply) BETWEEN 1 AND 1000);
ALTER TABLE task_messages ADD COLUMN IF NOT EXISTS replied_at TEXT;
ALTER TABLE task_messages ADD COLUMN IF NOT EXISTS replied_by INTEGER REFERENCES users(user_id);
ALTER TABLE task_messages ADD COLUMN IF NOT EXISTS reply_read_at TEXT;
