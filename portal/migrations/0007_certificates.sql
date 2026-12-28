-- Class teachers and coordinators to copy on emails about a team's volunteers,
-- separated by commas.
ALTER TABLE teams ADD COLUMN cc_emails TEXT NOT NULL DEFAULT '';

-- Blank certificates, managed by admins in the portal. They are kept here and not
-- in the repository or the website, which anyone can read.
CREATE TABLE certificate_designs (
  activity_key TEXT PRIMARY KEY,  -- lower case; empty for the one used when an activity has none
  image TEXT NOT NULL,            -- a JPEG as a data: address
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);
