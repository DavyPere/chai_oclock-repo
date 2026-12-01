import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

async function sha256Hex(input: string) {
  const bytes = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

Deno.serve(async (req: Request) => {
  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
    );

    const suppliedKey = req.headers.get("x-chai-key") ?? "";
    if (!suppliedKey) {
      return new Response(JSON.stringify({ error: "missing sync key" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    const tokenHash = await sha256Hex(suppliedKey);
    const { data: client, error: clientError } = await supabase
      .from("sync_clients")
      .select("id, enabled")
      .eq("token_hash", tokenHash)
      .maybeSingle();

    if (clientError || !client?.enabled) {
      return new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    await supabase
      .from("sync_clients")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", client.id);

    const url = new URL(req.url);
    const edition = url.searchParams.get("edition");

    if (edition !== "morning" && edition !== "evening") {
      return new Response(JSON.stringify({ error: "edition must be morning or evening" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const { data, error } = await supabase
      .from("content_packages")
      .select(`
        id,
        edition,
        content_type,
        headline,
        poster_text,
        caption,
        template_id,
        staged_date,
        status,
        approved_at,
        image_asset_id,
        assets!content_packages_image_asset_id_fkey (
          storage_bucket,
          storage_path,
          mime_type
        )
      `)
      .eq("edition", edition)
      .eq("status", "approved")
      .order("staged_date", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      return new Response(JSON.stringify({ error: error.message }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (!data) {
      return new Response(JSON.stringify({ error: "no approved content found", edition }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    let image_url: string | null = null;
    const asset = Array.isArray(data.assets) ? data.assets[0] : data.assets;

    if (asset?.storage_path && asset?.storage_bucket) {
      const { data: signed, error: signedError } = await supabase
        .storage
        .from(asset.storage_bucket)
        .createSignedUrl(asset.storage_path, 600);

      if (!signedError) image_url = signed?.signedUrl ?? null;
    } else if (data.content_type === "system_test") {
      image_url = `${Deno.env.get("SUPABASE_URL")}/functions/v1/test-image`;
    }

    return new Response(JSON.stringify({
      id: data.id,
      edition: data.edition,
      headline: data.headline,
      poster_text: data.poster_text,
      caption: data.caption,
      template_id: data.template_id,
      staged_date: data.staged_date,
      status: data.status,
      approved_at: data.approved_at,
      image_url,
    }), {
      headers: { "Content-Type": "application/json" },
      status: 200,
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});