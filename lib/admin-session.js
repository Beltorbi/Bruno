import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { BlobPreconditionFailedError, get, put } from "@vercel/blob";

const cookieName = "__Host-bruno-admin";
const lifetime = 6 * 60 * 60;
const windowMs = 15 * 60 * 1000;
const ratePath = "admin-auth/attempts.json";
const hash = (value) => createHash("sha256").update(value).digest();

export function adminConfigured() {
  return Boolean(process.env.ADMIN_PASSWORD && process.env.SESSION_SECRET);
}

export function sameOrigin(request) {
  return request.headers.get("origin") === new URL(request.url).origin;
}

export function passwordMatches(password) {
  return typeof password === "string" && password.length <= 2048 &&
    adminConfigured() && timingSafeEqual(hash(password), hash(process.env.ADMIN_PASSWORD));
}

function sign(payload) {
  return createHmac("sha256", process.env.SESSION_SECRET)
    .update("bruno-admin:v1:").update(hash(process.env.ADMIN_PASSWORD)).update(payload)
    .digest("base64url");
}

function cookie(value, age) {
  return `${cookieName}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict`;
}

export function startSession() {
  const expiry = Math.floor(Date.now() / 1000) + lifetime;
  const payload = `${expiry}.${randomBytes(24).toString("base64url")}`;
  return cookie(`${payload}.${sign(payload)}`, lifetime);
}

export function endSession() {
  return cookie("", 0);
}

export function hasSession(request) {
  if (!adminConfigured()) return false;
  const entry = request.headers.get("cookie")?.split(";")
    .map((item) => item.trim()).find((item) => item.startsWith(cookieName + "="));
  const value = entry?.slice(cookieName.length + 1) ?? "";
  const parts = /^(\d{10})\.([A-Za-z0-9_-]{32})\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!parts) return false;
  const [, expiry, nonce, signature] = parts;
  const now = Math.floor(Date.now() / 1000);
  if (+expiry <= now || +expiry > now + lifetime) return false;
  const expected = sign(`${expiry}.${nonce}`);
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

export async function allowLoginAttempt(request) {
  // Vercel supplies the connection address. Keep only a keyed digest in the private store.
  const forwarded = request.headers.get("x-vercel-forwarded-for")?.trim() ?? "";
  const address = isIP(forwarded) ? forwarded : "unknown";
  const key = createHmac("sha256", process.env.SESSION_SECRET).update("login:" + address).digest("hex");
  for (let attempt = 0; attempt < 4; attempt++) {
    const now = Date.now();
    const current = await get(ratePath, { access: "private", useCache: false });
    const counts = current ? await new Response(current.stream).json() : {};
    for (const [id, value] of Object.entries(counts)) {
      if (value.until <= now) delete counts[id];
    }
    const bucket = counts[key] ?? { count: 0, until: now + windowMs };
    if (bucket.count >= 8) return false;
    counts[key] = { ...bucket, count: bucket.count + 1 };
    const etag = current?.blob.etag?.replace(/^W\//, "");
    if (current && !etag) throw new Error("Missing rate version");
    try {
      await put(ratePath, JSON.stringify(counts), {
        access: "private", contentType: "application/json",
        allowOverwrite: Boolean(etag), ...(etag ? { ifMatch: etag } : {})
      });
      return true;
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError ||
          /^Vercel Blob: Precondition failed: ETag mismatch\.?$/i.test(error?.message ?? "") ||
          (!etag && await get(ratePath, { access: "private", useCache: false }))) continue;
      throw error;
    }
  }
  throw new Error("Login attempt contention");
}
