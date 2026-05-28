import { useState, useEffect } from "react";

function App() {
  /* ================= ANIMATION ================= */
  const animationStyles = `
@keyframes fadeIn {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}

@keyframes slideUp {
  from { opacity: 0; transform: translateY(30px); }
  to { opacity: 1; transform: translateY(0); }
}
`;

  useEffect(() => {
    const style = document.createElement("style");
    style.innerHTML = animationStyles;
    document.head.appendChild(style);
  }, []);

  /* ================= STATES (FIXED) ================= */
  const [url, setUrl] = useState("");
  const [password, setPassword] = useState("");
  const [ip, setIp] = useState("");   // ✅ ONLY ONCE
  const [result, setResult] = useState(null);

  /* ================= API CALLS ================= */

  const checkURL = async () => {
    const res = await fetch("http://localhost:5000/api/url-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url })
    });
    setResult(await res.json());
  };

  const checkPassword = async () => {
    const res = await fetch("http://localhost:5000/api/password-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password })
    });
    setResult(await res.json());
  };

  const checkIP = async () => {
    const res = await fetch("http://localhost:5000/api/ip-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ip })
    });
    setResult(await res.json());
  };

  /* ================= UI ================= */
  return (
    <div style={styles.page}>

      <h1 style={styles.title}>🔐 Cyber Security Analyzer</h1>

      {/* URL */}
      <div style={styles.card}>
        <h3>URL Checker</h3>
        <input onChange={(e) => setUrl(e.target.value)} style={styles.input} />
        <button style={styles.button} onClick={checkURL}>Check URL</button>
      </div>

      {/* PASSWORD */}
      <div style={styles.card}>
        <h3>Password Checker</h3>
        <input type="password" onChange={(e) => setPassword(e.target.value)} style={styles.input} />
        <button style={styles.button} onClick={checkPassword}>Check Password</button>
      </div>

      {/* IP */}
      <div style={styles.card}>
        <h3>IP Checker</h3>
        <input onChange={(e) => setIp(e.target.value)} style={styles.input} />
        <button style={styles.button} onClick={checkIP}>Check IP</button>
      </div>

      {/* RESULT */}
      {result && (
        <div style={styles.result}>
          <h2>Result</h2>

          {result.risk !== undefined && <p>Risk: {result.risk}%</p>}
          {result.score !== undefined && <p>Score: {result.score}%</p>}

          <p>Status: {result.status}</p>

          <ul>
            {result.suggestions?.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        </div>
      )}

    </div>
  );
}

/* ================= STYLES (FIXED SAFE) ================= */
const styles = {
  page: {
    background: "linear-gradient(135deg, #0f172a, #020617)",
    minHeight: "100vh",
    color: "white",
    textAlign: "center",
    padding: "20px",
    fontFamily: "Arial"
  },

  title: {
    color: "#38bdf8"
  },

  card: {
    background: "#1e293b",
    padding: "15px",
    margin: "10px auto",
    borderRadius: "10px",
    width: "300px"
  },

  input: {
    width: "90%",
    padding: "8px",
    margin: "5px 0"
  },

  button: {
    width: "95%",
    padding: "8px",
    background: "#0ea5e9",
    border: "none",
    color: "white",
    cursor: "pointer"
  },

  result: {
    marginTop: "20px",
    background: "#111827",
    padding: "15px",
    borderRadius: "10px"
  }
};

export default App;