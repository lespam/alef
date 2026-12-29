/** Exam profiles. Port of backend services/profiles.py; locks are checked in server/index.ts. */

import type { AccommodationProfile, ActiveProfileState } from "@/lib/api";

import { db } from "./db";
import { ApiProblem, now, uuid } from "./http";

/** Only what this version has; the full app also locks AI, translation and connectors. */
const FEATURES: Record<string, string> = {
  dictionary: "Dictionary",
  word_prediction: "Word prediction",
  spell_check: "Spell-check",
  calculator: "Talking calculator",
  tts: "Read aloud",
  dictation: "Dictation",
};
interface ProfileRow extends AccommodationProfile {
  salt: string;
  hash: string;
  activated_at: string | null;
}
const ITERATIONS = 600_000;
const [MAX_TRIES, LOCKOUT_S] = [5, 30];

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

async function hash(password: string, salt: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: ITERATIONS }, key, 256);
  return hex(new Uint8Array(bits));
}

const publicView = (p: ProfileRow): AccommodationProfile => ({
  id: p.id,
  name: p.name,
  locked_features: p.locked_features,
  time_limit_minutes: p.time_limit_minutes,
  reader_prefs: p.reader_prefs,
  is_active: p.is_active,
});
const all = () => db.all<ProfileRow>("profiles");
const activeRow = async () => (await all()).find((p) => p.is_active) ?? null;

export async function listProfiles() {
  return (await all()).sort((a, b) => a.name.localeCompare(b.name)).map(publicView);
}

export async function activeProfile(): Promise<ActiveProfileState> {
  const p = await activeRow();
  const ends = p?.activated_at && p.time_limit_minutes ? Date.parse(p.activated_at) + p.time_limit_minutes * 60_000 : null;
  return {
    profile: p && publicView(p),
    locked: p?.locked_features ?? [],
    features: FEATURES,
    ends_at: ends ? new Date(ends).toISOString() : null,
    remaining_s: ends ? Math.max(0, Math.floor((ends - Date.now()) / 1000)) : null,
    time_up: !!ends && ends <= Date.now(),
  };
}

/** 403 while an exam profile is active (all changes) or while it locks `feature`. */
export async function guard(feature?: string) {
  const p = await activeRow();
  if (p && (!feature || p.locked_features.includes(feature)))
    throw new ApiProblem(403, feature ? `${FEATURES[feature]} is turned off by the profile “${p.name}”.` : `Leave the profile “${p.name}” first.`);
}

export async function createProfile(body: Partial<AccommodationProfile> & { name: string; password: string }) {
  await guard();
  const name = body.name?.trim();
  if (!name) throw new ApiProblem(422, "The profile needs a name");
  if ((body.password ?? "").length < 4) throw new ApiProblem(422, "The password needs at least 4 characters");
  if ((await all()).some((p) => p.name === name)) throw new ApiProblem(409, "A profile with that name exists");
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  const p: ProfileRow = {
    id: uuid(),
    name,
    locked_features: (body.locked_features ?? []).filter((f) => f in FEATURES).sort(),
    time_limit_minutes: body.time_limit_minutes || null,
    reader_prefs: body.reader_prefs ?? {},
    is_active: false,
    activated_at: null,
    salt,
    hash: await hash(body.password, salt),
  };
  await db.put("profiles", p);
  return publicView(p);
}

async function get(id: string) {
  const p = await db.get<ProfileRow>("profiles", id);
  if (!p) throw new ApiProblem(404, "Profile not found");
  return p;
}

export async function deleteProfile(id: string) {
  await guard();
  await db.remove("profiles", (await get(id)).id);
}

export async function activate(id: string) {
  await guard();
  await db.put("profiles", { ...(await get(id)), is_active: true, activated_at: now() });
  return activeProfile();
}

/** Kept in the database so that reloading the page doesn't give new tries. */
interface Tries {
  id: "unlock_tries";
  count: number;
  until: number;
}

export async function deactivate(password: string) {
  const p = await activeRow();
  if (!p) return activeProfile();
  const tries = (await db.get<Tries>("settings", "unlock_tries")) ?? { id: "unlock_tries", count: 0, until: 0 };
  if (tries.until > Date.now())
    throw new ApiProblem(429, `Too many wrong passwords. Wait ${Math.ceil((tries.until - Date.now()) / 1000)} s.`);
  if ((await hash(password, p.salt)) !== p.hash) {
    const count = tries.count + 1;
    const lock = count >= MAX_TRIES;
    await db.put<Tries>("settings", { id: "unlock_tries", count: lock ? 0 : count, until: lock ? Date.now() + LOCKOUT_S * 1000 : 0 });
    throw new ApiProblem(403, "Wrong password");
  }
  await db.remove("settings", "unlock_tries");
  await db.put("profiles", { ...p, is_active: false, activated_at: null });
  return activeProfile();
}
