// supabase/functions/generate-embeddings/index.ts
// --- FINAL WORKING VERSION based on the official Hugging Face model card ---
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';
// Import the official, documented way to use transformers.js in Deno
import { env, pipeline } from 'https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.1';
// These two lines are the critical missing piece from our first attempt.
// They configure the library for the Supabase Edge Function environment.
env.useBrowserCache = false;
env.allowLocalModels = false;
// Initialize the Supabase client in Admin Mode to update the database
const supabaseAdmin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'));
// Create a singleton instance of the pipeline.
// This allows the model to be reused between function invocations for faster performance.
class Pipeline {
  static task = 'feature-extraction';
  static model = 'Supabase/gte-small';
  static instance = null;
  static async getInstance() {
    if (this.instance === null) {
      this.instance = await pipeline(this.task, this.model);
    }
    return this.instance;
  }
}
Deno.serve(async (req)=>{
  const { row_id, input_text } = await req.json();
  if (!row_id || !input_text) {
    return new Response("Missing 'row_id' or 'input_text' in the request body.", {
      status: 400
    });
  }
  try {
    // 1. Generate the embedding using the transformers.js pipeline
    const extractor = await Pipeline.getInstance();
    const output = await extractor(input_text, {
      pooling: 'mean',
      normalize: true
    });
    const embedding = Array.from(output.data);
    // 2. Update the specific row in the 'corpus' table with the new embedding
    const { error: updateError } = await supabaseAdmin.from('corpus').update({
      embedding: embedding
    }).eq('id', row_id);
    if (updateError) {
      throw updateError;
    }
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
    // Return a detailed error if anything goes wrong
    return new Response(JSON.stringify({
      error: "An error occurred in the Edge Function.",
      errorMessage: error.message,
      errorStack: error.stack
    }), {
      headers: {
        'Content-Type': 'application/json'
      },
      status: 500
    });
  }
});
