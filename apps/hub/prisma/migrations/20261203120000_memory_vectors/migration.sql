-- Vector index in Postgres (pgvector), the alternative to Chroma chosen with
-- VECTOR_STORE=pgvector. The table is created on every database so the
-- migration history stays the same everywhere; it stays empty while Chroma
-- is in use. Every Postgres the hub runs on therefore needs pgvector
-- (the pgvector/pgvector image locally and on AWS; built in on Supabase).

-- Hand-written: the extension. Supabase keeps extensions in the `extensions`
-- schema (and its dashboard installs pgvector there), plain Postgres in
-- `public`. If pgvector is already installed, wherever it is, leave it alone.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN
      CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;
    ELSE
      CREATE EXTENSION IF NOT EXISTS vector;
    END IF;
  END IF;
END $$;

-- CreateTable, plus the HNSW index for cosine distance (hand-written: Prisma
-- cannot declare it). The type and operator class are qualified with the
-- extension's schema so this works whatever search_path the migration runs
-- with. At runtime both schemas are on the default search_path.
DO $$
DECLARE
  ext_schema text;
BEGIN
  SELECT n.nspname INTO ext_schema
  FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'vector';

  EXECUTE format($sql$
    CREATE TABLE "memory_vectors" (
        "entry_id" UUID NOT NULL,
        "project_id" UUID NOT NULL,
        "kind" "memory_kind" NOT NULL,
        "embedding" %I.vector(384) NOT NULL,

        CONSTRAINT "memory_vectors_pkey" PRIMARY KEY ("entry_id")
    )$sql$, ext_schema);

  EXECUTE format(
    'CREATE INDEX "memory_vectors_embedding_idx" ON "memory_vectors" USING hnsw ("embedding" %I.vector_cosine_ops)',
    ext_schema);
END $$;

-- CreateIndex
CREATE INDEX "memory_vectors_project_idx" ON "memory_vectors"("project_id");

-- AddForeignKey
ALTER TABLE "memory_vectors" ADD CONSTRAINT "memory_vectors_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "memory_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memory_vectors" ADD CONSTRAINT "memory_vectors_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
