// supabase/functions/generate-embeddings/index.ts
// --- FINAL VERSION with Wrapper Function for Deleting Jobs ---
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { env, pipeline } from 'https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.1';
env.useBrowserCache = false;
env.allowLocalModels = false;
const supabaseAdmin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'));
const extractor = await pipeline('feature-extraction', 'Supabase/gte-small');
// Helper function to process a single job
async function processJob(job) {
  const { row_id, table_name, msg_id } = job;
  // 1. Fetch the row content
  const { data: rows, error: selectError } = await supabaseAdmin.from(table_name).select('title_y, abstract, keywords, booktitle').eq('id', row_id);
  if (selectError) throw new Error(`Failed to fetch row ${row_id}: ${selectError.message}`);
  if (!rows || rows.length === 0) throw new Error(`Row with id ${row_id} not found.`);
  const rowData = rows[0];
  const concatenated_text = `${rowData.title_y || ''} ${rowData.abstract || ''} ${rowData.keywords || ''} ${rowData.booktitle || ''}`.trim();
  // 2. Generate the embedding
  const output = await extractor(concatenated_text, {
    pooling: 'mean',
    normalize: true
  });
  const embedding = Array.from(output.data);
  // 3. Update the row
  const { error: updateError } = await supabaseAdmin.from(table_name).update({
    embedding: embedding
  }).eq('id', row_id);
  if (updateError) throw new Error(`Failed to update row ${row_id}: ${updateError.message}`);
  //
  // --- THIS IS THE CORRECTED LINE ---
  // 4. Delete the job from the queue by calling our safe wrapper function.
  //
  const { error: deleteError } = await supabaseAdmin.rpc('delete_embedding_job', {
    msg_id_to_delete: msg_id
  });
  if (deleteError) throw new Error(`Failed to delete job ${msg_id}: ${deleteError.message}`);
}
// The main server handler
Deno.serve(async (req)=>{
  const { jobs } = await req.json();
  if (!jobs || !Array.isArray(jobs)) {
    return new Response("Request body must be a JSON object with a 'jobs' array.", {
      status: 400
    });
  }
  const results = await Promise.allSettled(jobs.map((job)=>processJob(job)));
  const failedJobs = results.filter((r)=>r.status === 'rejected');
  if (failedJobs.length > 0) {
    console.error("Some jobs failed:", failedJobs.map((j)=>j.reason?.message || j.reason));
  }
  return new Response(JSON.stringify({
    message: `Processed ${jobs.length} jobs.`,
    successes: jobs.length - failedJobs.length,
    failures: failedJobs.length
  }), {
    headers: {
      'Content-Type': 'application/json'
    },
    status: 200
  });
});
