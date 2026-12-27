import admin from "firebase-admin";

let initialized = false;
let initError = null;

function parsePrivateKey(raw) {
  if (!raw) return "";
  let key = String(raw);
  if (key.startsWith('"') && key.endsWith('"')) {
    key = key.slice(1, -1);
  }
  return key.replace(/\\n/g, "\n");
}

export function initFirebaseAdmin() {
  if (admin.apps.length > 0) {
    initialized = true;
    return true;
  }

  try {
    if (process.env.FIREBASE_SERVICE_ACCOUNT) {
      const parsed = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
      if (parsed.private_key) {
        parsed.private_key = parsePrivateKey(parsed.private_key);
      }
      admin.initializeApp({
        credential: admin.credential.cert(parsed),
      });
      initialized = true;
      return true;
    }

    const projectId =
      process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_ADMIN_PROJECT_ID;
    const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
    const privateKey = parsePrivateKey(process.env.FIREBASE_PRIVATE_KEY);

    if (projectId && clientEmail && privateKey) {
      admin.initializeApp({
        credential: admin.credential.cert({
          projectId,
          clientEmail,
          privateKey,
        }),
      });
      initialized = true;
      return true;
    }

    if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      admin.initializeApp({
        credential: admin.credential.applicationDefault(),
      });
      initialized = true;
      return true;
    }

    initError =
      "Firebase Admin credentials are not configured. Set FIREBASE_SERVICE_ACCOUNT, GOOGLE_APPLICATION_CREDENTIALS, or FIREBASE_PROJECT_ID/FIREBASE_CLIENT_EMAIL/FIREBASE_PRIVATE_KEY.";
    initialized = false;
    return false;
  } catch (error) {
    initError = error instanceof Error ? error.message : String(error);
    initialized = false;
    console.error("TraceX Firebase Admin initialization failed:", initError);
    return false;
  }
}

export function isFirebaseInitialized() {
  return initialized && admin.apps.length > 0;
}

export function getFirebaseInitError() {
  return initError;
}

export function getDb() {
  if (!isFirebaseInitialized() && !initFirebaseAdmin()) {
    const err = new Error(initError || "Firebase Admin is not configured.");
    err.status = 503;
    err.publicMessage = "Database service is not configured on this server.";
    throw err;
  }
  return admin.firestore();
}

export function getAdminAuth() {
  if (!isFirebaseInitialized() && !initFirebaseAdmin()) {
    const err = new Error(initError || "Firebase Admin is not configured.");
    err.status = 503;
    err.publicMessage = "Authentication service is not configured on this server.";
    throw err;
  }
  return admin.auth();
}

export default admin;
