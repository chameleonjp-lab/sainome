import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const CLIENT_VERSION = "sainome-web-3-edge-v1";
const MAX_REQUEST_BYTES = 8_000;
const ALLOWED_ORIGINS = new Set([
  "https://chameleonjp-lab.github.io",
  "https://chameleonjp.com",
]);
const ALLOWED_SLUG = "sainome_300_seconds";

function corsHeaders(req: Request) {
  const origin = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin)
      ? origin
      : "https://chameleonjp-lab.github.io",
    "Access-Control-Allow-Headers": "apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

function json(req: Request, status: number, value: unknown) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      ...corsHeaders(req),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function originAllowed(req: Request) {
  const origin = req.headers.get("origin");
  return !origin || ALLOWED_ORIGINS.has(origin);
}

function parseNamedKeys(value: string | undefined) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Object.values(parsed).filter(
      (candidate): candidate is string => typeof candidate === "string"
    );
  } catch {
    return [];
  }
}

function publicKeys() {
  return [
    ...parseNamedKeys(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS")),
    Deno.env.get("SUPABASE_ANON_KEY") || "",
  ].filter(Boolean);
}

function secretKey() {
  return (
    parseNamedKeys(Deno.env.get("SUPABASE_SECRET_KEYS"))[0] ||
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
    ""
  );
}

async function callRpc(name: string, body: Record<string, unknown>) {
  const url = Deno.env.get("SUPABASE_URL") || "";
  const key = secretKey();
  if (!url || !key) throw new Error("server_configuration_missing");
  const response = await fetch(
    `${url.replace(/\/$/, "")}/rest/v1/rpc/${encodeURIComponent(name)}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: key,
      },
      body: JSON.stringify(body),
    }
  );
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`internal_rpc_${name}_${response.status}`);
  return data;
}

async function readBody(req: Request) {
  const length = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(length) && length > MAX_REQUEST_BYTES) {
    throw new Error("request_too_large");
  }
  const text = await req.text();
  if (text.length > MAX_REQUEST_BYTES) throw new Error("request_too_large");
  const body = JSON.parse(text);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("invalid_json");
  }
  return body as Record<string, unknown>;
}

function validName(value: unknown) {
  return typeof value === "string" && value.trim() === value && value.length >= 1 && value.length <= 20;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(req) });
  }
  if (req.method !== "POST") return json(req, 405, { accepted: false, reason: "method_not_allowed" });
  if (!originAllowed(req)) return json(req, 403, { accepted: false, reason: "origin_not_allowed" });

  const suppliedKey = req.headers.get("apikey") || "";
  if (!suppliedKey || !publicKeys().includes(suppliedKey)) {
    return json(req, 401, { accepted: false, reason: "invalid_api_key" });
  }

  let body: Record<string, unknown>;
  try {
    body = await readBody(req);
  } catch (error) {
    return json(req, error instanceof Error && error.message === "request_too_large" ? 413 : 400, {
      accepted: false,
      reason: error instanceof Error ? error.message : "invalid_json",
    });
  }

  if (body.clientVersion !== CLIENT_VERSION) {
    return json(req, 409, { accepted: false, reason: "version_mismatch" });
  }

  const gameSlug = String(body.gameSlug || "");
  if (gameSlug !== ALLOWED_SLUG) {
    return json(req, 422, { accepted: false, reason: "invalid_game_slug" });
  }

  try {
    if (body.action === "start") {
      if (!validName(body.displayName)) return json(req, 422, { accepted: false, reason: "invalid_name" });
      const result = await callRpc("record_game_play", {
        p_display_name: body.displayName,
        p_game_slug: gameSlug,
        p_result_type: "play",
        p_client_version: CLIENT_VERSION,
      });
      return json(req, 200, result);
    }

    if (body.action === "submit") {
      if (!validName(body.displayName)) return json(req, 422, { accepted: false, reason: "invalid_name" });
      const score = Number(body.score);
      if (!Number.isInteger(score) || score < 0 || score > 100_000_000) {
        return json(req, 422, { accepted: false, reason: "invalid_score" });
      }
      const result = await callRpc("submit_score", {
        p_display_name: body.displayName,
        p_game_slug: gameSlug,
        p_score: score,
        p_client_version: CLIENT_VERSION,
      });
      return json(req, 200, result);
    }

    if (body.action === "ranking") {
      const result = await callRpc("get_best_score_ranking", {
        p_game_slug: gameSlug,
        p_limit: 10,
      });
      return json(req, 200, Array.isArray(result) ? result : []);
    }

    return json(req, 400, { accepted: false, reason: "invalid_action" });
  } catch (error) {
    console.error(JSON.stringify({
      event: "sainome_ranking_error",
      reason: error instanceof Error ? error.message : "unknown",
      action: body.action,
    }));
    return json(req, 502, { accepted: false, reason: "upstream_failed" });
  }
});
