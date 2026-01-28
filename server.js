const crypto = require("crypto");
const express = require("express");
const cookieParser = require("cookie-parser");
const path = require("path");
const { run, get, all } = require("./db");

const app = express();
const PORT = process.env.PORT || 3000;

const OTP_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

app.use(express.json());
app.use(cookieParser());
app.use(express.static(path.join(__dirname, "public")));

function nowIso() {
  return new Date().toISOString();
}

function hashValue(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function generateOtp() {
  const value = crypto.randomInt(100000, 1000000);
  return String(value);
}

function evaluateExpression(expression) {
  const cleaned = expression.replace(/\s+/g, "");
  if (!cleaned) {
    throw new Error("Expression is required.");
  }
  if (!/^[0-9+\-*/().]+$/.test(cleaned)) {
    throw new Error("Only numbers and operators + - * / ( ) are allowed.");
  }
  let result;
  try {
    result = Function(`"use strict"; return (${cleaned});`)();
  } catch (err) {
    throw new Error("Invalid expression.");
  }
  if (typeof result !== "number" || !Number.isFinite(result)) {
    throw new Error("Result is not a finite number.");
  }
  return String(result);
}

async function attachUser(req, res, next) {
  const token = req.cookies.session_token;
  if (!token) {
    next();
    return;
  }
  try {
    const tokenHash = hashValue(token);
    const session = await get(
      `
      SELECT sessions.user_id, sessions.expires_at, users.email
      FROM sessions
      JOIN users ON users.id = sessions.user_id
      WHERE sessions.token_hash = ?
    `,
      [tokenHash]
    );
    if (session && session.expires_at > nowIso()) {
      req.user = { id: session.user_id, email: session.email };
    }
  } catch (err) {
    console.error("Session lookup failed:", err);
  }
  next();
}

async function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashValue(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  await run(
    `
      INSERT INTO sessions (user_id, token_hash, created_at, expires_at)
      VALUES (?, ?, ?, ?)
    `,
    [userId, tokenHash, nowIso(), expiresAt]
  );
  res.cookie("session_token", token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: SESSION_TTL_MS,
  });
}

async function fetchHistory(userId) {
  return all(
    `
      SELECT expression, result, created_at
      FROM calculations
      WHERE user_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT 5
    `,
    [userId]
  );
}

async function trimHistory(userId) {
  await run(
    `
      DELETE FROM calculations
      WHERE user_id = ?
        AND id NOT IN (
          SELECT id FROM calculations
          WHERE user_id = ?
          ORDER BY created_at DESC, id DESC
          LIMIT 5
        )
    `,
    [userId, userId]
  );
}

app.use(attachUser);

app.get("/api/auth/me", (req, res) => {
  if (!req.user) {
    res.json({ user: null });
    return;
  }
  res.json({ user: { email: req.user.email } });
});

app.post("/api/auth/request-otp", async (req, res) => {
  const email = normalizeEmail(String(req.body.email || ""));
  const purpose = req.body.purpose === "login" ? "login" : "signup";

  if (!isValidEmail(email)) {
    res.status(400).json({ error: "Enter a valid email address." });
    return;
  }

  try {
    const existing = await get(
      "SELECT id, verified_at FROM users WHERE email = ?",
      [email]
    );
    if (purpose === "signup" && existing && existing.verified_at) {
      res
        .status(409)
        .json({ error: "Account already verified. Please log in." });
      return;
    }
    if (purpose === "login" && (!existing || !existing.verified_at)) {
      res
        .status(403)
        .json({ error: "No verified account found. Please sign up first." });
      return;
    }

    const otp = generateOtp();
    const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();
    await run(
      `
        INSERT INTO otp_requests (email, purpose, code_hash, expires_at, created_at)
        VALUES (?, ?, ?, ?, ?)
      `,
      [email, purpose, hashValue(otp), expiresAt, nowIso()]
    );

    const payload = { message: "OTP sent." };
    if (process.env.NODE_ENV !== "production") {
      payload.devOtp = otp;
    }
    res.json(payload);
  } catch (err) {
    console.error("OTP request failed:", err);
    res.status(500).json({ error: "Unable to send OTP right now." });
  }
});

app.post("/api/auth/verify-otp", async (req, res) => {
  const email = normalizeEmail(String(req.body.email || ""));
  const purpose = req.body.purpose === "login" ? "login" : "signup";
  const otp = String(req.body.otp || "").trim();

  if (!isValidEmail(email)) {
    res.status(400).json({ error: "Enter a valid email address." });
    return;
  }
  if (!/^\d{6}$/.test(otp)) {
    res.status(400).json({ error: "Enter the 6-digit OTP." });
    return;
  }

  try {
    const record = await get(
      `
        SELECT id, code_hash, expires_at
        FROM otp_requests
        WHERE email = ? AND purpose = ? AND consumed_at IS NULL
        ORDER BY created_at DESC
        LIMIT 1
      `,
      [email, purpose]
    );
    if (!record) {
      res.status(400).json({ error: "Request a new OTP first." });
      return;
    }
    if (record.expires_at <= nowIso()) {
      res.status(400).json({ error: "OTP expired. Request a new one." });
      return;
    }
    if (hashValue(otp) !== record.code_hash) {
      await run(
        "UPDATE otp_requests SET attempts = attempts + 1 WHERE id = ?",
        [record.id]
      );
      res.status(401).json({ error: "Incorrect OTP." });
      return;
    }

    await run("UPDATE otp_requests SET consumed_at = ? WHERE id = ?", [
      nowIso(),
      record.id,
    ]);

    let user = await get(
      "SELECT id, verified_at FROM users WHERE email = ?",
      [email]
    );

    if (purpose === "signup") {
      if (user && user.verified_at) {
        res
          .status(409)
          .json({ error: "Account already verified. Please log in." });
        return;
      }
      if (!user) {
        const createdAt = nowIso();
        const insertResult = await run(
          `
            INSERT INTO users (email, verified_at, created_at)
            VALUES (?, ?, ?)
          `,
          [email, nowIso(), createdAt]
        );
        user = { id: insertResult.lastID, verified_at: nowIso() };
      } else if (!user.verified_at) {
        await run("UPDATE users SET verified_at = ? WHERE id = ?", [
          nowIso(),
          user.id,
        ]);
      }
    } else if (!user || !user.verified_at) {
      res
        .status(403)
        .json({ error: "Account not verified. Please sign up first." });
      return;
    }

    await createSession(res, user.id);
    res.json({ user: { email } });
  } catch (err) {
    console.error("OTP verification failed:", err);
    res.status(500).json({ error: "Unable to verify OTP." });
  }
});

app.post("/api/auth/logout", async (req, res) => {
  const token = req.cookies.session_token;
  if (token) {
    try {
      await run("DELETE FROM sessions WHERE token_hash = ?", [
        hashValue(token),
      ]);
    } catch (err) {
      console.error("Logout cleanup failed:", err);
    }
  }
  res.clearCookie("session_token");
  res.json({ message: "Logged out." });
});

app.post("/api/calc", async (req, res) => {
  const expression = String(req.body.expression || "").trim();
  if (!expression) {
    res.status(400).json({ error: "Enter an expression to calculate." });
    return;
  }

  let result;
  try {
    result = evaluateExpression(expression);
  } catch (err) {
    res.status(400).json({ error: err.message });
    return;
  }

  try {
    let history = null;
    if (req.user) {
      await run(
        `
          INSERT INTO calculations (user_id, expression, result, created_at)
          VALUES (?, ?, ?, ?)
        `,
        [req.user.id, expression, result, nowIso()]
      );
      await trimHistory(req.user.id);
      history = await fetchHistory(req.user.id);
    }
    res.json({ result, history });
  } catch (err) {
    console.error("Calculation failed:", err);
    res.status(500).json({ error: "Unable to store calculation." });
  }
});

app.get("/api/history", async (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "Login required." });
    return;
  }
  try {
    const history = await fetchHistory(req.user.id);
    res.json({ history });
  } catch (err) {
    console.error("History fetch failed:", err);
    res.status(500).json({ error: "Unable to load history." });
  }
});

app.listen(PORT, () => {
  console.log(`Calculator server running on port ${PORT}`);
});
