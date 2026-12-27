import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import morgan from "morgan";
import { initFirebaseAdmin, isFirebaseInitialized } from "./lib/firebase.js";
import { isGroqConfigured } from "./services/groq.js";
import aiRoutes from "./routes/ai.js";
import sessionRoutes from "./routes/sessions.js";
import convertRoutes from "./routes/convert.js";
import friendRoutes from "./routes/friends.js";
import roomRoutes from "./routes/rooms.js";
import rateLimit from "./middleware/rateLimit.js";
import { securityHeaders } from "./middleware/securityHeaders.js";
import aiErrorHandler from "./middleware/aiErrorHandler.js";

dotenv.config();

const app = express();
app.disable("x-powered-by");
// Trust first reverse proxy (Render/Vercel/Nginx) so express-rate-limit uses real client IPs.
app.set("trust proxy", 1);

initFirebaseAdmin();

const rawOrigins =
  process.env.CLIENT_URL || process.env.CORS_ORIGIN || "http://localhost:3000";
const allowedOrigins = rawOrigins
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
const allowAllOrigins = allowedOrigins.includes("*");

app.use(securityHeaders);
app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      if (allowAllOrigins || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: !allowAllOrigins,
    exposedHeaders: ["Content-Disposition", "X-Request-Id"],
  })
);

app.use(express.json({ limit: "2mb" }));
app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev"));
app.use(rateLimit);

app.get("/", (_req, res) => {
  res.json({
    status: "online",
    service: "TraceX API",
    version: "1.1.1",
  });
});

app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "healthy",
    uptimeSeconds: Math.round(process.uptime()),
    firebaseConfigured: isFirebaseInitialized(),
    aiConfigured: isGroqConfigured(),
    timestamp: new Date().toISOString(),
  });
});

app.use("/api/ai", aiRoutes);
app.use("/api/sessions", sessionRoutes);
app.use("/api/convert", convertRoutes);
app.use("/api/friends", friendRoutes);
app.use("/api/rooms", roomRoutes);

app.use((_req, res) => {
  res.status(404).json({ success: false, error: "Endpoint not found." });
});

app.use(aiErrorHandler);

const PORT = Number(process.env.PORT) || 5000;

const server = app.listen(PORT, () => {
  console.log(
    JSON.stringify({
      level: "info",
      event: "server_started",
      port: PORT,
      firebaseConfigured: isFirebaseInitialized(),
      aiConfigured: isGroqConfigured(),
    })
  );
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    server.close(() => {
      process.exit(0);
    });
  });
}
