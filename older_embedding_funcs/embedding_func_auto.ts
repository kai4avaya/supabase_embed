// supabase/functions/generate-embeddings/index.ts
// --- THE FINAL CORRECTED VERSION ---
// This import is for the Deno runtime type definitions
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
// This is to connect back to the database to run the UPDATE
import postgres from 'https://deno.land/x/postgresjs@v3.4.5/mod.js';
//
// THE KEY DISCOVERY: 'Supabase' is a built-in global object. We do not import it.
// We can just use it directly to create the AI session.
//
const session = new Supabase.ai.Session('gte-small');
// Initialize the Postgres client to run the UPDATE command
const sql = postgres(Deno.env.get('SUPABASE_DB_URL'));
Deno.serve(async (req)=>{
  // Extract the ID and the content to embed from the request body
  const { row_id, input_text } = await req.json();
  if (!row_id || !input_text) {
    return new Response("Missing 'row_id' or 'input_text' in the request body.", {
      status: 400
    });
  }
  try {
    // 1. Generate the embedding using the built-in Supabase AI runtime
    const embedding = await session.run(input_text, {
      mean_pool: true,
      normalize: true
    });
    // 2. Update the specific row in the 'corpus' table with the new embedding
    await sql`
      update public.corpus
      set embedding = ${JSON.stringify(embedding)}
      where id = ${row_id}
    `;
    // Return a success message
    return new Response(JSON.stringify({
      message: `Successfully embedded row ${row_id}`
    }), {
      headers: {
        'Content-Type': 'application/json'
      },
      status: 200
    });
  } catch (error) {
    // If anything fails, log the error and return a server error
    console.error(`Failed to process row ${row_id}:`, error);
    return new Response(JSON.stringify({
      error: error.message
    }), {
      headers: {
        'Content-Type': 'application/json'
      },
      status: 500
    });
  }
});
