import { z } from "zod";
import { ME_URL, PUBLIC_URL, STATUS_URL } from "../shared/constants";
import { AuthError, type NightBeamAuth } from "./auth/session";
import { readBounded, secureFetch, type FetchLike } from "./net/http";

// Server responses are parsed leniently (extra fields are ignored): the client must keep working
// when the website adds fields. Everything we DO use is validated.
const nullableStr = z.string().nullable().optional();

export const meSchema = z.object({
  ok: z.literal(true),
  user: z.object({ id: z.string(), displayName: z.string().nullable().optional(), image: nullableStr }),
  registration: z.object({ id: z.string(), status: z.string(), role: z.string() }).nullable().optional(),
  eventUuid: nullableStr,
  eventUsername: nullableStr,
  discordVerified: z.boolean().optional(),
  discordStatus: z.enum(["VERIFIED", "NOT_MEMBER", "MISSING_ROLE", "UNAVAILABLE", "NOT_REGISTERED"]),
  season: z
    .object({
      slug: z.string(),
      name: z.string(),
      status: z.string(),
      serverId: z.string(),
      registrationOpen: z.boolean().optional(),
      minLauncherVersion: z.string().optional(),
      minModpackVersion: z.string().optional(),
    })
    .nullable()
    .optional(),
});
export type MeResponse = z.infer<typeof meSchema>;

const scheduleItem = z.object({ id: z.string(), slug: z.string(), title: z.string(), description: nullableStr, startsAt: z.string(), endsAt: nullableStr });
const announcement = z.object({ id: z.string(), title: z.string(), bodyMd: z.string(), publishedAt: z.string(), pinned: z.boolean().optional() });

export const statusSchema = z.object({
  ok: z.literal(true),
  season: z.object({ slug: z.string(), name: z.string(), status: z.string(), serverId: z.string(), serverAddress: z.string() }).nullable(),
  countdown: z.object({ target: z.string().nullable(), at: z.string().nullable(), msRemaining: z.number().nullable() }).optional(),
  joinOpen: z.boolean().optional(),
  seasonJoinOpen: z.boolean().optional(),
  onlineCount: z.number().int().nonnegative().nullable().optional(),
  nextEvent: scheduleItem.nullable().optional(),
  announcements: z.array(announcement).optional(),
  minLauncherVersion: z.string().optional(),
  minModpackVersion: z.string().optional(),
});
export type StatusResponse = z.infer<typeof statusSchema>;

export const publicSchema = z.object({
  ok: z.literal(true),
  season: z
    .object({
      slug: z.string(),
      name: z.string(),
      status: z.string(),
      timezone: z.string().optional(),
      startsAt: nullableStr,
      endsAt: nullableStr,
      registrationOpen: z.boolean().optional(),
      registered: z.number().optional(),
      maxPlayers: z.number().optional(),
    })
    .nullable(),
  schedule: z.array(scheduleItem).optional(),
  announcements: z.array(announcement).optional(),
});
export type PublicResponse = z.infer<typeof publicSchema>;

export async function fetchPublic(f: FetchLike, signal?: AbortSignal): Promise<{ data: PublicResponse; serverDateMs: number | null }> {
  const res = await secureFetch(f, PUBLIC_URL, { headers: { Accept: "application/json" }, signal });
  if (!res.ok) throw new Error(`public overview HTTP ${res.status}`);
  const date = Date.parse(res.headers.get("date") ?? "");
  const data = publicSchema.parse(JSON.parse((await readBounded(res, 1024 * 1024)).toString("utf8")));
  return { data, serverDateMs: Number.isFinite(date) ? date : null };
}

async function authedJson<T>(auth: NightBeamAuth, url: string, schema: z.ZodType<T>): Promise<T> {
  const res = await auth.authedFetch(url);
  if (res.status === 401) throw new AuthError("invalid_grant", "unauthorised");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return schema.parse(JSON.parse((await readBounded(res, 1024 * 1024)).toString("utf8")));
}

export const fetchMe = (auth: NightBeamAuth) => authedJson(auth, ME_URL, meSchema);
export const fetchStatus = (auth: NightBeamAuth) => authedJson(auth, STATUS_URL, statusSchema);
