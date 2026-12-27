import express from "express";
import admin from "firebase-admin";
import { getDb } from "../lib/firebase.js";
import { verifyUser } from "../middleware/auth.js";

const router = express.Router();

const MOTIVATION_MAX = 200;

async function findUserByTraceXId(db, traceXId) {
  const normalized = String(traceXId || "").trim().toUpperCase();
  if (!normalized || normalized.length > 20) return null;

  let snap = await db.collection("users").where("tracexId", "==", normalized).limit(1).get();
  if (snap.empty) {
    snap = await db.collection("users").where("traceId", "==", normalized).limit(1).get();
  }
  return snap.empty ? null : snap.docs[0];
}

router.post("/request", verifyUser, async (req, res, next) => {
  try {
    const db = getDb();
    const targetDoc = await findUserByTraceXId(db, req.body?.traceXId);
    if (!targetDoc) {
      return res.status(404).json({ success: false, error: "TraceX ID not found." });
    }

    const targetUid = targetDoc.id;
    if (targetUid === req.user.uid) {
      return res.status(400).json({ success: false, error: "You cannot add yourself." });
    }

    const targetData = targetDoc.data() || {};
    if (targetData.hideTraceXId) {
      return res.status(403).json({
        success: false,
        error: "This user has disabled discovery by TraceX ID.",
      });
    }
    if ((targetData.blockedUsers || []).includes(req.user.uid)) {
      return res.status(403).json({ success: false, error: "Unable to send friend request." });
    }
    if ((targetData.friends || []).includes(req.user.uid)) {
      return res.status(409).json({ success: false, error: "You are already friends." });
    }
    if ((targetData.receivedReqs || []).includes(req.user.uid)) {
      return res.status(409).json({ success: false, error: "Friend request already sent." });
    }

    const batch = db.batch();
    batch.set(
      db.collection("users").doc(targetUid),
      { receivedReqs: admin.firestore.FieldValue.arrayUnion(req.user.uid) },
      { merge: true }
    );
    batch.set(
      db.collection("users").doc(req.user.uid),
      { sentReqs: admin.firestore.FieldValue.arrayUnion(targetUid) },
      { merge: true }
    );
    await batch.commit();

    return res.status(200).json({
      success: true,
      target: {
        uid: targetUid,
        name: targetData.name || "TraceX Student",
        tracexId: targetData.tracexId || targetData.traceId || "",
      },
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/accept", verifyUser, async (req, res, next) => {
  try {
    const senderUid = String(req.body?.uid || "").trim();
    if (!senderUid || senderUid === req.user.uid || senderUid.includes("/")) {
      return res.status(400).json({ success: false, error: "Invalid user ID." });
    }

    const db = getDb();
    const myRef = db.collection("users").doc(req.user.uid);
    const senderRef = db.collection("users").doc(senderUid);

    await db.runTransaction(async (tx) => {
      const mySnap = await tx.get(myRef);
      const myData = mySnap.data() || {};
      if (!(myData.receivedReqs || []).includes(senderUid)) {
        const err = new Error("No pending request from this user.");
        err.status = 404;
        throw err;
      }
      tx.set(
        myRef,
        {
          friends: admin.firestore.FieldValue.arrayUnion(senderUid),
          receivedReqs: admin.firestore.FieldValue.arrayRemove(senderUid),
        },
        { merge: true }
      );
      tx.set(
        senderRef,
        {
          friends: admin.firestore.FieldValue.arrayUnion(req.user.uid),
          sentReqs: admin.firestore.FieldValue.arrayRemove(req.user.uid),
        },
        { merge: true }
      );
    });

    return res.json({ success: true });
  } catch (error) {
    return next(error);
  }
});

router.post("/reject", verifyUser, async (req, res, next) => {
  try {
    const senderUid = String(req.body?.uid || "").trim();
    if (!senderUid || senderUid.includes("/")) {
      return res.status(400).json({ success: false, error: "Invalid user ID." });
    }

    const db = getDb();
    const batch = db.batch();
    batch.set(
      db.collection("users").doc(req.user.uid),
      { receivedReqs: admin.firestore.FieldValue.arrayRemove(senderUid) },
      { merge: true }
    );
    batch.set(
      db.collection("users").doc(senderUid),
      { sentReqs: admin.firestore.FieldValue.arrayRemove(req.user.uid) },
      { merge: true }
    );
    await batch.commit();

    return res.json({ success: true });
  } catch (error) {
    return next(error);
  }
});

router.post("/remove", verifyUser, async (req, res, next) => {
  try {
    const friendUid = String(req.body?.uid || "").trim();
    if (!friendUid || friendUid.includes("/")) {
      return res.status(400).json({ success: false, error: "Invalid user ID." });
    }

    const db = getDb();
    const batch = db.batch();
    batch.set(
      db.collection("users").doc(req.user.uid),
      { friends: admin.firestore.FieldValue.arrayRemove(friendUid) },
      { merge: true }
    );
    batch.set(
      db.collection("users").doc(friendUid),
      { friends: admin.firestore.FieldValue.arrayRemove(req.user.uid) },
      { merge: true }
    );
    await batch.commit();

    return res.json({ success: true });
  } catch (error) {
    return next(error);
  }
});

router.post("/block", verifyUser, async (req, res, next) => {
  try {
    const targetUid = String(req.body?.uid || "").trim();
    if (!targetUid || targetUid === req.user.uid || targetUid.includes("/")) {
      return res.status(400).json({ success: false, error: "Invalid user ID." });
    }

    const db = getDb();
    const batch = db.batch();
    batch.set(
      db.collection("users").doc(req.user.uid),
      {
        blockedUsers: admin.firestore.FieldValue.arrayUnion(targetUid),
        friends: admin.firestore.FieldValue.arrayRemove(targetUid),
        receivedReqs: admin.firestore.FieldValue.arrayRemove(targetUid),
        sentReqs: admin.firestore.FieldValue.arrayRemove(targetUid),
      },
      { merge: true }
    );
    batch.set(
      db.collection("users").doc(targetUid),
      {
        friends: admin.firestore.FieldValue.arrayRemove(req.user.uid),
        receivedReqs: admin.firestore.FieldValue.arrayRemove(req.user.uid),
        sentReqs: admin.firestore.FieldValue.arrayRemove(req.user.uid),
      },
      { merge: true }
    );
    await batch.commit();

    return res.json({ success: true });
  } catch (error) {
    return next(error);
  }
});

router.post("/motivate", verifyUser, async (req, res, next) => {
  try {
    const targetUid = String(req.body?.uid || "").trim();
    const message = String(req.body?.message || "").trim().slice(0, MOTIVATION_MAX);

    if (!targetUid || !message || targetUid === req.user.uid || targetUid.includes("/")) {
      return res.status(400).json({ success: false, error: "Valid recipient and message required." });
    }

    const db = getDb();
    const mySnap = await db.collection("users").doc(req.user.uid).get();
    const myData = mySnap.data() || {};
    if (!(myData.friends || []).includes(targetUid)) {
      return res.status(403).json({
        success: false,
        error: "You can only send motivation cards to accepted friends.",
      });
    }

    await db.collection("users").doc(targetUid).collection("motivations").add({
      fromUid: req.user.uid,
      fromName: myData.name || "Friend",
      message,
      createdAt: Date.now(),
    });

    return res.status(201).json({ success: true });
  } catch (error) {
    return next(error);
  }
});

export default router;
