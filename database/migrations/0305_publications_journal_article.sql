-- Journal papers stay visible in the full list even when the model scores them below the curation threshold.
ALTER TABLE publications ADD COLUMN journal_article boolean NOT NULL DEFAULT false;
