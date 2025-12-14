

# Automated Embeddings on Row Insert using Supabase

This guide outlines a robust method for automatically generating `gte-small` vector embeddings for new rows added to a table in Supabase. It uses a "fire-and-forget" asynchronous architecture that is reliable and efficient.

## Architecture Overview

The system works by decoupling the initial `INSERT` from the embedding generation process.

1.  A new row is inserted into the `corpus` table.
2.  An `AFTER INSERT` trigger on the table fires.
3.  The trigger calls a PostgreSQL function.
4.  The PostgreSQL function uses `PERFORM net.http_post(...)` to call an Edge Function. `PERFORM` is crucial as it makes a "fire-and-forget" call without waiting for a response.
5.  The Edge Function receives the ID of the new row and the text to be embedded.
6.  It uses the built-in `Supabase.ai` runtime to generate the vector embedding.
7.  Finally, the Edge Function connects back to the database and runs an `UPDATE` command to fill in the `embedding` column for the correct row.

## Prerequisites

Before you begin, ensure you have the following set up in your Supabase project:

1.  **Enable Extensions**: Go to `Database` -\> `Extensions` in your dashboard and enable:
      * `vector` (for storing embeddings)
      * `pg_net` (for making HTTP requests from Postgres)
2.  **Set Up Vault Secret**: You must store your `service_role_key` in the Vault for the trigger to securely call the Edge Function.
      * Go to `Project Settings` -\> `Vault`.
      * Create a new secret with the **Name**: `service_role_key`.
      * For the **Value**, paste your project's `service_role` key found in `Project Settings` -\> `API`.

## Implementation Steps

### Step 1: The Database Table

First, define the table that will store your content and the resulting embedding. The `embedding` column should be of type `vector(384)` for the `gte-small` model.

```sql
-- Table to store your content and embeddings
CREATE TABLE public.corpus (
    id bigint NOT NULL PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
    paper_key text,
    title_y text,
    abstract text,
    keywords text,
    booktitle text,
    -- Add any other content columns you need...
    embedding public.vector(384)
);
```

### Step 2: The SQL Trigger Function

This function prepares the data and makes the fire-and-forget call to the Edge Function.

```sql
-- SQL function to be called by the trigger
CREATE OR REPLACE FUNCTION public.generate_and_set_embedding()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  concatenated_text TEXT;
  service_key TEXT;
BEGIN
  -- Retrieve the secret service_role_key from the Vault
  SELECT decrypted_secret INTO service_key FROM vault.decrypted_secrets WHERE name = 'service_role_key';

  IF service_key IS NULL THEN
    RAISE EXCEPTION 'Failed to retrieve service_role_key from Vault. Is it named correctly?';
  END IF;
  
  -- Concatenate the text fields from the newly inserted row
  concatenated_text := NEW.title_y || ' ' || COALESCE(NEW.abstract, '') || ' ' || COALESCE(NEW.keywords, '') || ' ' || COALESCE(NEW.booktitle, '');

  -- Use PERFORM to call the Edge Function asynchronously and discard the result.
  -- The Edge Function will handle updating the table in the background.
  PERFORM net.http_post(
      -- Replace with your project's specific Edge Function URL
      url := 'https://sggjzinndcgduwbosfcw.supabase.co/functions/v1/generate-embeddings',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || service_key),
      body := jsonb_build_object(
        'row_id', NEW.id, -- Pass the ID of the new row
        'input_text', concatenated_text -- Pass the text to be embedded
      )
  );

  RETURN NEW; -- Return the new row immediately without the embedding
  
END;
$$;
```

### Step 3: The Database Trigger

This trigger executes the function *after* a row is inserted, which is crucial so that the `NEW.id` is available.

```sql
-- Create the trigger to fire AFTER a new row is inserted
CREATE TRIGGER generate_embedding_on_insert
  AFTER INSERT ON public.corpus
  FOR EACH ROW
  EXECUTE FUNCTION public.generate_and_set_embedding();
```

### Step 4: The Edge Function

This is the code for the function that does the heavy lifting. Create it at the path `supabase/functions/generate-embeddings/index.ts`.

```typescript
// supabase/functions/generate-embeddings/index.ts

// This import is for the Deno runtime type definitions
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
// This is to connect back to the database to run the UPDATE
import postgres from 'https://deno.land/x/postgresjs@v3.4.5/mod.js'

// The 'Supabase' object is a built-in global in the Edge Runtime.
// We use it directly to create the AI session without importing it.
const session = new Supabase.ai.Session('gte-small');

// Initialize the Postgres client to run the UPDATE command
const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!)

Deno.serve(async (req) => {
  // Extract the ID and the content to embed from the request body
  const { row_id, input_text } = await req.json();

  if (!row_id || !input_text) {
    return new Response("Missing 'row_id' or 'input_text' in the request body.", { status: 400 });
  }

  try {
    // 1. Generate the embedding using the built-in Supabase AI runtime
    const embedding = await session.run(input_text, {
      mean_pool: true,
      normalize: true,
    });

    // 2. Update the specific row in the 'corpus' table with the new embedding
    await sql`
      update public.corpus
      set embedding = ${JSON.stringify(embedding)}
      where id = ${row_id}
    `;

    // Return a success message
    return new Response(JSON.stringify({ message: `Successfully embedded row ${row_id}` }), {
      headers: { 'Content-Type': 'application/json' },
      status: 200,
    });
  } catch (error) {
    // If anything fails, log the error and return a server error
    console.error(`Failed to process row ${row_id}:`, error);
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { 'Content-Type': 'application/json' },
      status: 500,
    });
  }
});
```

### Step 5: Deploy and Test

1.  **Deploy the Function**: From your terminal, run:
    ```bash
    supabase functions deploy generate-embeddings
    ```
2.  **Test**: Insert a new row into your table.
    ```sql
    INSERT INTO public.corpus (paper_key, title_y, abstract)
    VALUES ('README-TEST-01', 'Testing the README', 'This is a test of the final working architecture.');
    ```
3.  **Verify**: Wait a few seconds for the asynchronous process to complete, then check your data.
    ```sql
    SELECT id, paper_key, embedding FROM public.corpus WHERE paper_key = 'README-TEST-01';
    ```
    The `embedding` column should now be populated.

## Troubleshooting

If the embedding column remains `NULL` after waiting 20-30 seconds, the first and most important place to look for errors is the **Edge Function Logs** in your Supabase Dashboard.