const express = require("express");
const cors = require("cors");

const app = express();

app.use(cors());
app.use(express.json());

/* ================= URL CHECK ================= */
app.post("/api/url-check", (req, res) => {
  const { url } = req.body;

  let risk = 0;
  let suggestions = [];

  if (!url) return res.json({ error: "URL required" });

  if (!url.startsWith("https")) {
    risk += 25;
    suggestions.push("Use HTTPS");
  }

  const badWords = ["login", "bank", "free", "verify", "prize"];

  badWords.forEach(word => {
    if (url.toLowerCase().includes(word)) {
      risk += 20;
      suggestions.push(`Suspicious word: ${word}`);
    }
  });

  risk = Math.min(risk, 100);

  res.json({
    risk,
    status: risk < 30 ? "Safe" : risk < 70 ? "Medium Risk" : "High Risk",
    suggestions
  });
});

/* ================= PASSWORD CHECK ================= */
app.post("/api/password-check", (req, res) => {
  const { password } = req.body;

  let score = 100;
  let suggestions = [];

  if (!password) return res.json({ error: "Password required" });

  if (password.length < 8) {
    score -= 30;
    suggestions.push("Use at least 8 characters");
  }

  if (!/[A-Z]/.test(password)) {
    score -= 15;
    suggestions.push("Add uppercase letters");
  }

  if (!/[0-9]/.test(password)) {
    score -= 15;
    suggestions.push("Add numbers");
  }

  if (!/[!@#$%^&*]/.test(password)) {
    score -= 20;
    suggestions.push("Add special characters");
  }

  score = Math.max(0, Math.min(score, 100));

  res.json({
    score,
    status: score > 70 ? "Strong" : score > 40 ? "Medium" : "Weak",
    suggestions
  });
});

/* ================= IP CHECK (FIXED) ================= */
app.post("/api/ip-check", (req, res) => {
  const { ip } = req.body;

  if (!ip) return res.json({ error: "IP required" });

  let risk = 0;
  let suggestions = [];

  if (ip === "127.0.0.1") {
    risk = 5;
    suggestions.push("Localhost IP (safe)");
  } 
  else if (ip.startsWith("192.168") || ip.startsWith("10.")) {
    risk = 15;
    suggestions.push("Private network IP");
  } 
  else if (!ip.includes(".")) {
    risk = 60;
    suggestions.push("Invalid IP format");
  } 
  else {
    risk = 40;
    suggestions.push("Public IP detected");
  }

  res.json({
    risk,
    status: risk < 30 ? "Safe" : risk < 70 ? "Medium Risk" : "High Risk",
    suggestions
  });
});

app.listen(5000, () => {
  console.log("Server running on http://localhost:5000");
});