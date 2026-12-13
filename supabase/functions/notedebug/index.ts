// Retired (07/12/2026). Was a one-off check while fixing how morning delivery notes open on phones; it is kept
// deployed only as this stub because the Supabase tools used here cannot delete a function. Safe to delete from
// the Supabase dashboard (Edge Functions → notedebug → Delete) or with `supabase functions delete notedebug`.
Deno.serve(() => new Response("gone", { status: 410 }));
