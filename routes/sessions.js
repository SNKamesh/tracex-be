import express from "express";
import admin from "firebase-admin";
import { getDb } from "../lib/firebase.js";
import { verifyUser } from "../middleware/auth.js";

const router = express.Router();

const ALLOWED_RANKS = new Set(["S", "A", "B", "C", "D"]);
const ALLOWED_MODES = new Set(["solo", "group", "beast", "microstrict"]);

function timestampMillis(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (value && typeof value === "object") {
    if (typeof value.toMillis === "function") {
      try {
        return value.toMillis();
      } catch {
        return 0;
      }
    }
    const seconds = value._seconds ?? value.seconds;
    if (typeof seconds === "number") return seconds * 1000;
  }
  return 0;
}

router.post("/", verifyUser, async (req, res, next) => {
  try {
    const body = req.body || {};
    const durationSeconds = Number(body.durationSeconds);
    const distractions = body.distractions === undefined ? 0 : Number(body.distractions);
    const focusScore = body.focusScore === undefined ? null : Number(body.focusScore);
    const beastModeBlocked =
      body.beastModeBlocked === undefined ? 0 : Number(body.beastModeBlocked);

    if (!Number.isSafeInteger(durationSeconds) || durationSeconds < 1 || durationSeconds > 86400) {
      return res.status(400).json({
        success: false,
        error: "durationSeconds must be a whole number between 1 and 86400.",
      });
    }

    if (!Number.isSafeInteger(distractions) || distractions < 0 || distractions > 10000) {
      return res.status(400).json({
        success: false,
        error: "distractions must be a non-negative whole number.",
      });
    }

    if (
      focusScore !== null &&
      (!Number.isFinite(focusScore) || focusScore < 0 || focusScore > 100)
    ) {
      return res.status(400).json({
        success: false,
        error: "focusScore must be between 0 and 100.",
      });
    }

    if (
      !Number.isSafeInteger(beastModeBlocked) ||
      beastModeBlocked < 0 ||
      beastModeBlocked > 10000
    ) {
      return res.status(400).json({
        success: false,
        error: "beastModeBlocked must be a non-negative whole number.",
      });
    }

    const rank =
      typeof body.rank === "string" && ALLOWED_RANKS.has(body.rank.toUpperCase())
        ? body.rank.toUpperCase()
        : null;

    const mode =
      typeof body.mode === "string" && ALLOWED_MODES.has(body.mode.toLowerCase())
        ? body.mode.toLowerCase()
        : "solo";

    const endedAt = body.endedAt === undefined ? Date.now() : Number(body.endedAt);
    if (!Number.isFinite(endedAt) || endedAt <= 0 || endedAt > Date.now() + 60_000) {
      return res.status(400).json({
        success: false,
        error: "Invalid endedAt timestamp.",
      });
    }

    const worldId =
      typeof body.worldId === "string" ? body.worldId.trim().slice(0, 80) : null;
    const worldName =
      typeof body.worldName === "string" ? body.worldName.trim().slice(0, 100) : null;

    const db = getDb();
    const session = {
      userId: req.user.uid,
      durationSeconds,
      focusScore,
      distractions,
      beastModeBlocked,
      rank,
      mode,
      worldId,
      worldName,
      endedAt,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    const saved = await db.collection("sessions").add(session);

    return res.status(201).json({
      success: true,
      id: saved.id,
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/", verifyUser, async (req, res, next) => {
  try {
    const requestedLimit = Number(req.query.limit);
    const limit =
      Number.isInteger(requestedLimit) && requestedLimit >= 1 && requestedLimit <= 200
        ? requestedLimit
        : 100;

    const db = getDb();
    // Single-field query avoids requiring a composite Firestore index.
    const snapshot = await db
      .collection("sessions")
      .where("userId", "==", req.user.uid)
      .get();

    const sessions = snapshot.docs
      .sort(
        (a, b) =>
          timestampMillis(b.get("createdAt") || b.get("endedAt")) -
          timestampMillis(a.get("createdAt") || a.get("endedAt"))
      )
      .slice(0, limit)
      .map((doc) => ({
        id: doc.id,
        ...doc.data(),
      }));

    return res.json({ success: true, sessions });
  } catch (error) {
    return next(error);
  }
});

router.delete("/:id", verifyUser, async (req, res, next) => {
  try {
    const sessionId = String(req.params.id || "").trim();
    if (!sessionId || sessionId.length > 128 || sessionId.includes("/")) {
      return res.status(400).json({ success: false, error: "Invalid session ID." });
    }

    const db = getDb();
    const ref = db.collection("sessions").doc(sessionId);
    const doc = await ref.get();

    if (!doc.exists) {
      return res.status(404).json({ success: false, error: "Session not found." });
    }

    if (doc.data()?.userId !== req.user.uid) {
      return res.status(403).json({ success: false, error: "Not authorized to delete this session." });
    }

    await ref.delete();
    return res.json({ success: true });
  } catch (error) {
    return next(error);
  }
});

export default router;
