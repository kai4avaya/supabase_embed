// supabase/functions/semantic-search/index.ts
// --- CORRECTED VERSION ---
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';
// Import the official, documented way to use transformers.js in Deno
import { env, pipeline } from 'https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.1';
// Configure the environment for the Deno runtime
env.useBrowserCache = false;
env.allowLocalModels = false;
// Initialize the Supabase client to call our database function
const supabase = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_ANON_KEY'), {
  global: {
    headers: {
      Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`
    }
  }
});
// Create a singleton instance of the pipeline for performance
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
  const { query, match_count } = await req.json();
  if (!query) {
    return new Response(JSON.stringify({
      error: "Missing 'query' parameter"
    }), {
      status: 400,
      headers: {
        'Content-Type': 'application/json'
      }
    });
  }
  const count = match_count || 5; // Default to 5 matches
  try {
    // 1. Generate an embedding for the user's query using the reliable pipeline
    const extractor = await Pipeline.getInstance();
    const output = await extractor(query, {
      pooling: 'mean',
      normalize: true
    });
    const query_embedding = Array.from(output.data);
    // 2. Call our database function to find the most similar articles
    const { data: articles, error } = await supabase.rpc('match_corpus_articles', {
      query_embedding: query_embedding,
      match_threshold: 0.70,
      match_count: count
    });
    if (error) {
      throw error;
    }
    // 3. Return the found articles
    return new Response(JSON.stringify(articles), {
      headers: {
        'Content-Type': 'application/json'
      },
      status: 200
    });
  } catch (error) {
    console.error("Error processing semantic search:", error);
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
