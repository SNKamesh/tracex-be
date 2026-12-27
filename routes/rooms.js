import crypto from "node:crypto";
import express from "express";
import admin from "firebase-admin";
import { getDb } from "../lib/firebase.js";
import { verifyUser } from "../middleware/auth.js";

const router = express.Router();

const TIER_LIMITS = {
  freemium: 20,
  free: 20,
  pro: 100,
  supreme: 200,
};

const APPROVED_WALLPAPERS = new Set([
  "orbit",
  "rain",
  "exam",
  "zen",
  "library-night",
  "minimal-desk",
  "alpine-dawn",
  "obsidian-grid",
]);

function generateRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i += 1) {
    code += chars[crypto.randomInt(chars.length)];
  }
  return code;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 32).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== "string") return false;
  const [salt, keyHex] = storedHash.split(":");
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 32);
  const keyBuf = Buffer.from(keyHex, "hex");
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

router.get("/", verifyUser, async (_req, res, next) => {
  try {
    const db = getDb();
    const snap = await db
      .collection("studyRooms")
      .where("isPublic", "==", true)
      .limit(40)
      .get();

    const rooms = snap.docs.map((doc) => {
      const data = doc.data();
      return {
        code: doc.id,
        name: data.name,
        wallpaper: data.wallpaper || "orbit",
        hostName: data.hostName || "Host",
        participantCount: Array.isArray(data.participants) ? data.participants.length : 0,
        maxParticipants: data.maxParticipants || 20,
        requiresPassword: Boolean(data.passwordHash),
        locked: Boolean(data.locked),
        micEnabled: Boolean(data.micEnabled),
        createdAt: data.createdAt || 0,
      };
    });

    return res.json({ success: true, rooms });
  } catch (error) {
    return next(error);
  }
});

router.post("/", verifyUser, async (req, res, next) => {
  try {
    const db = getDb();
    const userDoc = await db.collection("users").doc(req.user.uid).get();
    const userData = userDoc.data() || {};
    const tier = String(userData.subscriptionTier || "freemium").toLowerCase();
    const tierLimit = TIER_LIMITS[tier] || 20;

    const name = String(req.body?.name || "").trim().slice(0, 80);
    if (!name) {
      return res.status(400).json({ success: false, error: "Session name is required." });
    }

    const requestedMax = Number(req.body?.maxParticipants || tierLimit);
    const maxParticipants = Math.min(
      tierLimit,
      Math.max(2, Number.isFinite(requestedMax) ? Math.floor(requestedMax) : tierLimit)
    );

    const wallpaper = APPROVED_WALLPAPERS.has(req.body?.wallpaper)
      ? req.body.wallpaper
      : "orbit";

    const micRequested = Boolean(req.body?.micEnabled);
    const micEligible = Boolean(userData.micEligible18Plus);
    const micEnabled = micRequested && micEligible;

    const rawPassword = typeof req.body?.password === "string" ? req.body.password.trim() : "";
    const passwordHash = rawPassword ? hashPassword(rawPassword.slice(0, 64)) : null;

    let code = generateRoomCode();
    for (let i = 0; i < 6; i += 1) {
      const existing = await db.collection("studyRooms").doc(code).get();
      if (!existing.exists) break;
      code = generateRoomCode();
    }

    const roomData = {
      code,
      name,
      hostUid: req.user.uid,
      hostName: userData.name || "Host",
      hostTier: tier,
      maxParticipants,
      wallpaper,
      isPublic: !passwordHash && req.body?.isPublic !== false,
      passwordHash,
      locked: false,
      micEnabled,
      participants: [req.user.uid],
      blockedUsers: [],
      sharedGoals: [],
      createdAt: Date.now(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    await db.collection("studyRooms").doc(code).set(roomData);

    return res.status(201).json({
      success: true,
      room: {
        code,
        name,
        maxParticipants,
        wallpaper,
        isPublic: roomData.isPublic,
        requiresPassword: Boolean(passwordHash),
        micEnabled,
        micRestrictedNotice: micRequested && !micEligible
          ? "Microphone disabled because 18+ eligibility is not verified."
          : null,
      },
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/:code/join", verifyUser, async (req, res, next) => {
  try {
    const code = String(req.params.code || "").trim().toUpperCase();
    if (!/^[A-Z0-9]{4,10}$/.test(code)) {
      return res.status(400).json({ success: false, error: "Invalid session code." });
    }

    const db = getDb();
    const ref = db.collection("studyRooms").doc(code);

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        const err = new Error("Study session not found.");
        err.status = 404;
        throw err;
      }

      const data = snap.data() || {};
      if ((data.blockedUsers || []).includes(req.user.uid)) {
        const err = new Error("You are blocked from this room.");
        err.status = 403;
        throw err;
      }

      const participants = Array.isArray(data.participants) ? data.participants : [];
      const alreadyIn = participants.includes(req.user.uid);

      if (!alreadyIn && data.locked) {
        const err = new Error("This room is currently locked by the host.");
        err.status = 403;
        throw err;
      }

      if (!alreadyIn && data.passwordHash) {
        const provided = typeof req.body?.password === "string" ? req.body.password : "";
        if (!verifyPassword(provided, data.passwordHash)) {
          const err = new Error("Incorrect room password.");
          err.status = 403;
          throw err;
        }
      }

      if (!alreadyIn && participants.length >= (data.maxParticipants || 20)) {
        const err = new Error("This session has reached its participant limit.");
        err.status = 409;
        throw err;
      }

      if (!alreadyIn) {
        tx.update(ref, {
          participants: admin.firestore.FieldValue.arrayUnion(req.user.uid),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
    });

    return res.json({ success: true, code });
  } catch (error) {
    return next(error);
  }
});

router.post("/:code/leave", verifyUser, async (req, res, next) => {
  try {
    const code = String(req.params.code || "").trim().toUpperCase();
    if (!/^[A-Z0-9]{4,10}$/.test(code)) {
      return res.status(400).json({ success: false, error: "Invalid session code." });
    }
    const db = getDb();
    await db.collection("studyRooms").doc(code).update({
      participants: admin.firestore.FieldValue.arrayRemove(req.user.uid),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return res.json({ success: true });
  } catch (error) {
    return next(error);
  }
});

router.post("/:code/lock", verifyUser, async (req, res, next) => {
  try {
    const code = String(req.params.code || "").trim().toUpperCase();
    const db = getDb();
    const ref = db.collection("studyRooms").doc(code);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ success: false, error: "Room not found." });
    if (snap.data()?.hostUid !== req.user.uid) {
      return res.status(403).json({ success: false, error: "Only the host can lock or unlock this room." });
    }
    const locked = Boolean(req.body?.locked);
    await ref.update({ locked, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    return res.json({ success: true, locked });
  } catch (error) {
    return next(error);
  }
});

router.post("/:code/block", verifyUser, async (req, res, next) => {
  try {
    const code = String(req.params.code || "").trim().toUpperCase();
    const targetUid = String(req.body?.uid || "").trim();
    if (!targetUid || targetUid === req.user.uid || targetUid.includes("/")) {
      return res.status(400).json({ success: false, error: "Invalid target user." });
    }
    const db = getDb();
    const ref = db.collection("studyRooms").doc(code);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ success: false, error: "Room not found." });
    if (snap.data()?.hostUid !== req.user.uid) {
      return res.status(403).json({ success: false, error: "Only the host can block users." });
    }
    await ref.update({
      blockedUsers: admin.firestore.FieldValue.arrayUnion(targetUid),
      participants: admin.firestore.FieldValue.arrayRemove(targetUid),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return res.json({ success: true });
  } catch (error) {
    return next(error);
  }
});

router.post("/:code/wallpaper", verifyUser, async (req, res, next) => {
  try {
    const code = String(req.params.code || "").trim().toUpperCase();
    const wallpaper = String(req.body?.wallpaper || "").trim();
    if (!APPROVED_WALLPAPERS.has(wallpaper)) {
      return res.status(400).json({ success: false, error: "Wallpaper is not in the approved list." });
    }
    const db = getDb();
    const ref = db.collection("studyRooms").doc(code);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ success: false, error: "Room not found." });
    if (snap.data()?.hostUid !== req.user.uid) {
      return res.status(403).json({ success: false, error: "Only the host can change the room wallpaper." });
    }
    const userDoc = await db.collection("users").doc(req.user.uid).get();
    const tier = String(userDoc.data()?.subscriptionTier || "freemium").toLowerCase();
    const proOnly = new Set(["library-night", "minimal-desk"]);
    const supremeOnly = new Set(["alpine-dawn", "obsidian-grid"]);
    if (supremeOnly.has(wallpaper) && tier !== "supreme") {
      return res.status(403).json({ success: false, error: "This wallpaper requires Supreme tier." });
    }
    if (proOnly.has(wallpaper) && tier !== "pro" && tier !== "supreme") {
      return res.status(403).json({ success: false, error: "This wallpaper requires Pro or Supreme tier." });
    }
    await ref.update({ wallpaper, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    return res.json({ success: true, wallpaper });
  } catch (error) {
    return next(error);
  }
});

export default router;
