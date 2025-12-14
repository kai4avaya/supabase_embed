# Supabase Embeddings

This project implements a vector embedding system using Supabase. It uses Edge Functions to generate embeddings from text and perform semantic searches against those embeddings stored in the database.

## Architecture

The system relies on the following core components:

-   **Supabase Database:** Stores the source data and their corresponding vector embeddings.
-   **Edge Functions:**
    -   `generate-embeddings`: A function that accepts text input, processes it using an embedding model (e.g., via an external API or local library), and returns the vector representation.
    -   `semantic-search`: A function that takes a search query, generates its embedding, and queries the database to find the most similar records using vector similarity search (likely HNSW or IVFFlat indexes).
-   **Configuration:** The project relies on environment variables defined in `supabase/.env` to manage API keys and database connections secure from the codebase.

## Project Structure

-   `supabase/`: Core Supabase configuration.
    -   `functions/generate-embeddings/`: Edge Function for creating embeddings.
    -   `functions/semantic-search/`: Edge Function for vector search.
    -   `.env`: Local environment variables (not tracked in git).
-   `older_embedding_funcs/`: Archive of previous embedding implementations.

## How to Run

1.  **Prerequisites:**
    Ensure you have the Supabase CLI installed on your machine.

2.  **Configuration:**
    Create a `supabase/.env` file if it does not exist. This file must contain the necessary API keys and secrets required by the Edge Functions.

3.  **Start the Local Development Environment:**
    Run the Supabase stack locally to test functions and database changes.

    ```bash
    supabase start
    ```

4.  **Deploying Functions:**
    To deploy the edge functions to your linked Supabase project:

    ```bash
    supabase functions deploy generate-embeddings
    supabase functions deploy semantic-search
    ```

## Important Note on Git History

The Git history of this repository has been rewritten to remove sensitive files. If you are collaborating on this project, you may need to reset your local history to match the remote.
