Automated Embeddings & Semantic Search with SupabaseThis document outlines a complete, production-ready system for automatically generating vector embeddings for data inserted into a Supabase database and providing a semantic search API endpoint.The architecture is designed to be robust, scalable, and resilient, handling both single-row inserts and large bulk uploads without timing out or hitting resource limits.Table of ContentsFinal Architecture OverviewPrerequisites & SetupImplementation: The Database BackendStep 1: The corpus TableStep 2: The Queueing FunctionStep 3: The Database TriggersStep 4: The Queue Processor FunctionStep 5: The Cron Job SchedulerStep 6: The Search Matcher FunctionStep 7: The Job Deletion Wrapper FunctionImplementation: The Edge FunctionsThe generate-embeddings FunctionThe semantic-search FunctionUsage & ScriptsPython Script for Data IngestionPython Script for Semantic SearchMonitoring & TroubleshootingFinal Architecture OverviewThis system uses a queue-based architecture to decouple data insertion from the CPU-intensive work of generating embeddings.Data Insertion: A row is inserted into or updated in the corpus table.Trigger: An AFTER INSERT OR UPDATE trigger fires.Queueing: The trigger's only job is to add a small "to-do" message (containing the row_id) into a pgmq message queue. This is an extremely fast operation.Cron Job: A pg_cron job runs automatically every 10 seconds.Batch Processing: The cron job executes a SQL function that reads a small, manageable batch of jobs from the queue (e.g., 5 jobs).Edge Function Call: The SQL function makes a single "fire-and-forget" call to the generate-embeddings Edge Function, passing the batch of jobs.Embedding & Update: The Edge Function loops through the jobs in the batch. For each job, it:a. Fetches the row's text content from the database.b. Generates the vector embedding using the transformers.js library.c. Updates the correct row in the corpus table with the new embedding.d. Deletes the completed job from the pgmq queue.Semantic Search: A separate semantic-search Edge Function provides an API endpoint that takes a text query, generates an embedding for it, and calls a database function to find the most similar articles using pgvector.This design prevents the "thundering herd" problem and avoids timeouts by processing the workload in steady, reliable batches.Prerequisites & SetupIn your Supabase Dashboard, enable the following:Extensions (Database -> Extensions):vectorpg_netpgmqpg_cronVault Secrets (Project Settings -> Vault):Create a secret named service_role_key and paste your project's service_role key as the value.Implementation: The Database BackendRun the following SQL commands in your Supabase SQL Editor.Step 1: The corpus TableDefine the table with a UNIQUE constraint on paper_key to prevent duplicates.CREATE TABLE public.corpus (
  id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
  paper_key text UNIQUE,
  paper_text text,
  title_x text,
  title_normalized text,
  title_y text,
  author text,
  year integer,
  doi text,
  url text,
  abstract text,
  booktitle text,
  articleno text,
  numpages integer,
  keywords text,
  location text,
  series text,
  publisher text,
  address text,
  isbn text,
  pdf_link text,
  bibtex text,
  year_url text,
  embedding public.vector(384),
  debug_output jsonb,
  metadata jsonb,
  CONSTRAINT corpus_pkey PRIMARY KEY (id)
);
Step 2: The Queueing FunctionThis function adds a job to the queue. SECURITY DEFINER is critical for permissions.CREATE OR REPLACE FUNCTION public.queue_embedding_job()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  PERFORM pgmq.send(
    'embedding_jobs',
    jsonb_build_object(
      'row_id', NEW.id,
      'table_name', TG_TABLE_NAME,
      'schema_name', TG_TABLE_SCHEMA
    )
  );
  RETURN NEW;
END;
$$;
Step 3: The Database TriggersThese triggers call the queueing function on INSERT or UPDATE.-- Trigger for new rows
CREATE TRIGGER queue_embedding_on_insert
  AFTER INSERT ON public.corpus
  FOR EACH ROW
  EXECUTE FUNCTION public.queue_embedding_job();

-- Trigger for updated rows
CREATE TRIGGER queue_embedding_on_update
  AFTER UPDATE OF title_y, abstract, keywords, booktitle ON public.corpus
  FOR EACH ROW
  EXECUTE FUNCTION public.queue_embedding_job();
Step 4: The Queue Processor FunctionThis function is run by the cron job. It reads a batch of jobs from the queue and calls the Edge Function. Note the batch size is set to 1 for stability on all tiers. You can increase this on paid tiers if needed.CREATE OR REPLACE FUNCTION public.process_embedding_queue()
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  job RECORD;
  jobs_batch JSONB[] := ARRAY[]::JSONB[];
  service_key TEXT;
BEGIN
  SELECT decrypted_secret INTO service_key FROM vault.decrypted_secrets WHERE name = 'service_role_key';
  IF service_key IS NULL THEN
    RAISE EXCEPTION 'service_role_key not found in vault';
  END IF;

  -- Read a small batch of jobs to avoid timeouts
  FOR job IN
    SELECT msg_id, read_ct, enqueued_at, vt, message
    FROM pgmq.read('embedding_jobs', 30, 1) -- visibility_timeout: 30s, batch_size: 1
  LOOP
    jobs_batch := array_append(jobs_batch, job.message || jsonb_build_object('msg_id', job.msg_id));
  END LOOP;

  IF array_length(jobs_batch, 1) > 0 THEN
    PERFORM net.http_post(
      url := 'https://sggjzinndcgduwbosfcw.supabase.co/functions/v1/generate-embeddings',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || service_key),
      body := jsonb_build_object('jobs', jobs_batch)
    );
  END IF;
END;
$$;
Step 5: The Cron Job SchedulerThis schedules the processor to run every 10 seconds.SELECT cron.schedule(
  'process-embedding-queue-job',
  '10 seconds',
  'SELECT public.process_embedding_queue()'
);
Step 6: The Search Matcher FunctionThis function contains the vector search logic.CREATE OR REPLACE FUNCTION match_corpus_articles (
  query_embedding vector(384),
  match_threshold float,
  match_count int
)
RETURNS TABLE (
  id bigint,
  paper_key text,
  title_y text,
  abstract text,
  keywords text,
  booktitle text,
  similarity float
)
LANGUAGE sql STABLE
AS $$
  SELECT
    corpus.id,
    corpus.paper_key,
    corpus.title_y,
    corpus.abstract,
    corpus.keywords,
    corpus.booktitle,
    1 - (corpus.embedding <=> query_embedding) as similarity
  FROM
    corpus
  WHERE 1 - (corpus.embedding <=> query_embedding) > match_threshold
  ORDER BY
    similarity DESC
  LIMIT
    match_count;
$$;
Step 7: The Job Deletion Wrapper FunctionThis secure wrapper allows the Edge Function to delete completed jobs from the queue.CREATE OR REPLACE FUNCTION public.delete_embedding_job(msg_id_to_delete BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  RETURN pgmq.delete('embedding_jobs', msg_id_to_delete);
END;
$$;
Implementation: The Edge FunctionsThe generate-embeddings FunctionPath: supabase/functions/generate-embeddings/index.tsThis function processes batches of jobs from the queue.import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { env, pipeline } from 'https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.1'

// Configure the environment for the Deno runtime
env.useBrowserCache = false;
env.allowLocalModels = false;

// Initialize the Supabase admin client
const supabaseAdmin = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
);

// Initialize the model pipeline at the top level for reuse ("warm" functions)
const extractor = await pipeline('feature-extraction', 'Supabase/gte-small');

// Helper function to process a single job from the batch
async function processJob(job) {
  const { row_id, table_name, msg_id } = job;

  const { data: rows, error: selectError } = await supabaseAdmin
    .from(table_name)
    .select('title_y, abstract, keywords, booktitle')
    .eq('id', row_id);

  if (selectError) throw new Error(`Failed to fetch row ${row_id}: ${selectError.message}`);
  if (!rows || rows.length === 0) throw new Error(`Row with id ${row_id} not found.`);
  const rowData = rows[0];

  const concatenated_text = `${rowData.title_y || ''} ${rowData.abstract || ''} ${rowData.keywords || ''} ${rowData.booktitle || ''}`.trim();

  const output = await extractor(concatenated_text, { pooling: 'mean', normalize: true });
  const embedding = Array.from(output.data);

  const { error: updateError } = await supabaseAdmin
    .from(table_name)
    .update({ embedding: embedding })
    .eq('id', row_id);

  if (updateError) throw new Error(`Failed to update row ${row_id}: ${updateError.message}`);

  const { error: deleteError } = await supabaseAdmin.rpc('delete_embedding_job', {
    msg_id_to_delete: msg_id
  });

  if (deleteError) throw new Error(`Failed to delete job ${msg_id}: ${deleteError.message}`);
}

// The main server handler
Deno.serve(async (req) => {
  const { jobs } = await req.json();

  if (!jobs || !Array.isArray(jobs)) {
    return new Response("Request body must be a JSON object with a 'jobs' array.", { status: 400 });
  }

  const results = await Promise.allSettled(
    jobs.map(job => processJob(job))
  );

  const failedJobs = results.filter(r => r.status === 'rejected');
  if (failedJobs.length > 0) {
    console.error("Some jobs failed:", failedJobs.map(j => j.reason?.message || j.reason));
  }

  return new Response(JSON.stringify({
    message: `Processed ${jobs.length} jobs.`,
    successes: jobs.length - failedJobs.length,
    failures: failedJobs.length,
  }), {
    headers: { 'Content-Type': 'application/json' },
    status: 200,
  });
});
The semantic-search FunctionPath: supabase/functions/semantic-search/index.tsThis provides the public API endpoint for searching.import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { env, pipeline } from 'https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.1'

// Configure the environment for the Deno runtime
env.useBrowserCache = false;
env.allowLocalModels = false;

// Initialize the Supabase client to call our database function
const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_ANON_KEY')!,
  { global: { headers: { Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!}` } } }
);

// Create a singleton instance of the pipeline for performance
const extractor = await pipeline('feature-extraction', 'Supabase/gte-small');

Deno.serve(async (req) => {
  const { query, match_count } = await req.json();

  if (!query) {
    return new Response(JSON.stringify({ error: "Missing 'query' parameter" }), { status: 400, headers: { 'Content-Type': 'application/json' } });
  }
  const count = match_count || 5;

  try {
    // Generate an embedding for the user's query
    const output = await extractor(query, {
      pooling: 'mean',
      normalize: true,
    });
    const query_embedding = Array.from(output.data);

    // Call our database function to find the most similar articles
    const { data: articles, error } = await supabase.rpc('match_corpus_articles', {
      query_embedding: query_embedding,
      match_threshold: 0.70, // Adjust this threshold as needed
      match_count: count
    });

    if (error) {
      throw error;
    }

    return new Response(JSON.stringify(articles), {
      headers: { 'Content-Type': 'application/json' },
      status: 200,
    });
  } catch (error) {
    console.error("Error processing semantic search:", error);
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { 'Content-Type': 'application/json' },
      status: 500,
    });
  }
});
Usage & ScriptsPython Script for Data IngestionThis script can be used to bulk-upload your JSON data. The upsert with on_conflict will prevent duplicates thanks to the UNIQUE constraint on paper_key.(The full Python ingestion script from our conversation would go here)Python Script for Semantic SearchThis script demonstrates how to call your semantic-search endpoint.import json
import os
from supabase import create_client, Client

# --- Supabase Configuration ---
SUPABASE_URL = os.environ.get("SUPA_URL", "https://sggjzinndcgduwbosfcw.supabase.co")
SUPABASE_KEY = os.environ.get("SUPA_KEY", "YOUR_ANON_KEY") # Use your anon key for public search

supabase: Client = create_client(SUPABASE_URL, SUPABASE_KEY)

def semantic_search(query: str, match_count: int = 5):
    print(f"\n🚀 Performing semantic search for: '{query}'...")
    try:
        response_bytes = supabase.functions.invoke(
            "semantic-search",
            invoke_options={'body': {'query': query, 'match_count': match_count}}
        )
        response_data = json.loads(response_bytes.decode('utf-8'))
        
        if isinstance(response_data, dict) and 'error' in response_data:
            print(f"❌ Edge function returned an error: {response_data.get('errorMessage')}")
            return None

        print(f"✅ Found {len(response_data)} potential matches.")
        return response_data
        
    except Exception as e:
        print(f"❌ An unexpected error occurred: {e}")
        return None

# --- Example Usage ---
if __name__ == "__main__":
    search_results = semantic_search(query="latest advancements in AI", match_count=5)
    if search_results:
        print("\n--- Top Search Results ---")
        # (Add display logic here)
Monitoring & TroubleshootingCheck Queue Status: To see how many jobs are waiting to be processed, run:SELECT * FROM pgmq.metrics('embedding_jobs');
"CPU Time exceeded" or 546 Errors: This means your batch size is too large for your Supabase tier's resources. The safest batch size is 1. You can edit the process_embedding_queue function to change the batch size.Queue is Empty but Embeddings are NULL: This means no jobs are being created. Ensure your INSERT and UPDATE triggers exist and that your queue_embedding_job function has SECURITY DEFINER. To re-queue all existing items, run the "dummy update":UPDATE public.corpus SET title_y = title_y || '' WHERE embedding IS NULL;
