import { getAdminAuth, isFirebaseInitialized } from "../lib/firebase.js";

export async function verifyUser(req, res, next) {
  try {
    const header = req.headers.authorization;

    if (!header || !header.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        error: "Authentication required.",
      });
    }

    const token = header.slice("Bearer ".length).trim();
    if (!token) {
      return res.status(401).json({
        success: false,
        error: "Authentication token missing.",
      });
    }

    if (!isFirebaseInitialized()) {
      getAdminAuth();
    }

    const decoded = await getAdminAuth().verifyIdToken(token);

    req.user = {
      uid: decoded.uid,
      email: decoded.email || "",
      emailVerified: Boolean(decoded.email_verified),
    };

    return next();
  } catch (error) {
    if (error?.status === 503) {
      return res.status(503).json({
        success: false,
        error: "Authentication service is not configured on this server.",
      });
    }

    console.error(`[${req.requestId || "no-id"}] Auth middleware error:`, error?.code || error?.message);

    return res.status(401).json({
      success: false,
      error: "Invalid or expired session token.",
    });
  }
}