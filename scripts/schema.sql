-- mutha-flippin: resale inventory from photo album
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS items (
    id              INTEGER PRIMARY KEY,
    lot             TEXT,               -- human label, e.g. "008"
    category        TEXT,               -- t-shirt | button-up | polo | jacket | hoodie | hat
    brand           TEXT,
    size            TEXT,
    colorway        TEXT,
    material        TEXT,               -- fiber content as written on tag
    graphic         TEXT,               -- logo / print / pattern / emblem description
    tag_text        TEXT,               -- verbatim tag details (RN#, country, care, copyright year)
    est_era         TEXT,
    condition_notes TEXT,
    confidence      TEXT,               -- high | medium | low  (grouping + ID confidence)
    needs_review    INTEGER DEFAULT 0,
    identified_at   TEXT,
    created_at      TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS images (
    id            INTEGER PRIMARY KEY,
    orig_name     TEXT NOT NULL UNIQUE,  -- IMG_1234.HEIC
    work_path     TEXT NOT NULL,         -- normalized jpeg I actually read
    capture_time  TEXT,
    time_source   TEXT,                  -- exif | spotlight | mtime
    seq           INTEGER,               -- shot order across whole album
    gap_seconds   INTEGER,               -- seconds since previous shot
    sha256        TEXT,
    item_id       INTEGER REFERENCES items(id) ON DELETE SET NULL,
    shot_type     TEXT,                  -- overhead | tag-brand | tag-size | tag-material | detail | other
    notes         TEXT
);

CREATE INDEX IF NOT EXISTS idx_images_item ON images(item_id);
CREATE INDEX IF NOT EXISTS idx_images_seq  ON images(seq);

-- Proposed groupings before I confirm them visually.
CREATE TABLE IF NOT EXISTS clusters (
    cluster_no  INTEGER,
    image_id    INTEGER REFERENCES images(id) ON DELETE CASCADE,
    PRIMARY KEY (cluster_no, image_id)
);

-- Sold-listing comparables, gathered after cataloging.
CREATE TABLE IF NOT EXISTS comps (
    id           INTEGER PRIMARY KEY,
    item_id      INTEGER REFERENCES items(id) ON DELETE CASCADE,
    source       TEXT,               -- where the sold listing was seen
    title        TEXT,
    sold_price   REAL,
    sold_date    TEXT,
    condition    TEXT,
    url          TEXT,
    notes        TEXT,
    recorded_at  TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_comps_item ON comps(item_id);

CREATE VIEW IF NOT EXISTS v_pricing AS
SELECT i.lot, i.brand, i.category, i.size,
       COUNT(c.id)        AS comp_count,
       ROUND(MIN(c.sold_price), 2)  AS low,
       ROUND(AVG(c.sold_price), 2)  AS avg,
       ROUND(MAX(c.sold_price), 2)  AS high
FROM items i LEFT JOIN comps c ON c.item_id = i.id
GROUP BY i.id ORDER BY avg DESC;

CREATE VIEW IF NOT EXISTS v_listing AS
SELECT i.lot, i.category, i.brand, i.size, i.colorway, i.material,
       i.graphic, i.est_era, i.condition_notes, i.confidence,
       COUNT(im.id) AS photo_count,
       GROUP_CONCAT(im.orig_name, ' ') AS photos
FROM items i LEFT JOIN images im ON im.item_id = i.id
GROUP BY i.id ORDER BY i.lot;
