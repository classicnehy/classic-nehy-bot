
(async function () {
  "use strict";

  const toast = document.createElement("div");

  toast.style.cssText = `
    position:fixed;
    bottom:18px;
    right:18px;
    padding:12px 18px;
    background:rgba(17,25,44,.96);
    color:#f8fafc;
    border:1px solid rgba(56,189,248,.3);
    border-radius:12px;
    font-size:13px;
    z-index:99999;
    font-family:Inter,sans-serif;
    box-shadow:0 10px 30px rgba(0,0,0,.4);
    max-width:90%;
  `;

  document.body.appendChild(toast);

  const badge = document.getElementById("connectionBadge");
  const connText = document.getElementById("connectionText");
  const pairBtn = document.getElementById("wa-pair-btn");
  const phoneInput = document.getElementById("wa-phone");
  const codeDisplay = document.getElementById("wa-code-display");

  let client;
  let backendUrl;
  let busy = false;

  function showToast(message, success = false) {
    toast.textContent = message;
    toast.style.borderColor = success ? "#10b981" : "#ef4444";
    toast.style.display = "block";

    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => {
      toast.style.display = "none";
    }, 5000);
  }

  function setConnection(status) {
    if (connText) connText.textContent = status;

    if (badge) {
      badge.classList.toggle("connected", status === "Connected");
    }
  }

  async function apiRequest(path, options = {}) {
    if (!backendUrl) {
      throw new Error("Backend URL is not configured.");
    }

    const { data, error } = await client.auth.getSession();

    if (error) throw error;

    let session = data.session;

    if (!session) {
      throw new Error("Your login session has expired. Sign in again.");
    }

    // Refresh an expired access token.
    if (
      session.expires_at &&
      session.expires_at <= Math.floor(Date.now() / 1000) + 30
    ) {
      const refreshed = await client.auth.refreshSession();

      if (refreshed.error || !refreshed.data.session) {
        throw new Error("Login expired. Please sign in again.");
      }

      session = refreshed.data.session;
    }

    const headers = new Headers(options.headers || {});

    headers.set("Accept", "application/json");
    headers.set("Authorization", `Bearer ${session.access_token}`);

    if (options.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    let response;

    try {
      response = await fetch(`${backendUrl}${path}`, {
        ...options,
        headers
      });
    } catch (error) {
      throw new Error("Cannot reach the backend. Check your internet connection.");
    }

    const raw = await response.text();

    let result;

    try {
      result = JSON.parse(raw);
    } catch {
      console.error("Non-JSON backend response:", response.status, raw.slice(0, 500));

      throw new Error(
        `Backend returned an invalid response (HTTP ${response.status}).`
      );
    }

    if (response.status === 401 || response.status === 403) {
      throw new Error("Authentication failed. Please sign out and sign in again.");
    }

    if (!response.ok) {
      throw new Error(
        result.error ||
        result.message ||
        `Backend error: HTTP ${response.status}`
      );
    }

    return result;
  }

  function showPairingCode(code) {
    if (!codeDisplay) return;

    codeDisplay.textContent = code;
    codeDisplay.style.color = "#10b981";
    codeDisplay.style.borderColor = "rgba(16,185,129,.5)";
  }

  async function checkWhatsAppStatus() {
    try {
      const result = await apiRequest("/api/whatsapp/status");

      if (
        result.connected === true ||
        result.whatsapp === "Connected" ||
        result.status === "connected"
      ) {
        setConnection("Connected");
        showPairingCode("BOT ACTIVE");

        if (pairBtn) {
          pairBtn.disabled = true;
          pairBtn.textContent = "Device Already Linked";
        }
      } else {
        setConnection("Not Connected");
      }

      return true;

    } catch (error) {
      console.error("Status request failed:", error);
      setConnection("Backend Error");
      showToast(error.message);
      return false;
    }
  }

  try {
    if (!window.SUPABASE_URL || !window.SUPABASE_ANON_KEY) {
      throw new Error("Supabase configuration is missing.");
    }

    if (!window.supabase?.createClient) {
      throw new Error("Supabase library is not loaded.");
    }

    if (!window.BACKEND_URL) {
      throw new Error("Backend URL is missing from config.js.");
    }

    backendUrl = window.BACKEND_URL.replace(/\/+$/, "");

    client = window.supabase.createClient(
      window.SUPABASE_URL,
      window.SUPABASE_ANON_KEY
    );

    window.supabaseClient = client;

    const { data, error } = await client.auth.getSession();

    if (error) throw error;

    const authLink = document.querySelector('nav a[href="auth.html"]');

    if (authLink) {
      authLink.textContent = data.session ? "Dashboard" : "Sign In / Register";
      authLink.href = data.session ? "dashboard.html" : "auth.html";
    }

    if (!data.session) {
      setConnection("Sign In Required");

      if (pairBtn) {
        pairBtn.disabled = false;
        pairBtn.textContent = "Sign In to Connect";

        pairBtn.addEventListener("click", () => {
          window.location.href = "auth.html";
        });
      }

      showToast("Please sign in first.");
      return;
    }

    if (pairBtn) {
      pairBtn.disabled = false;
      pairBtn.textContent = "Generate Pairing Code";
    }

    await checkWhatsAppStatus();

    if (pairBtn) {
      pairBtn.addEventListener("click", async () => {
        if (busy) return;

        const phone = (phoneInput?.value || "")
          .trim()
          .replace(/\D/g, "");

        if (phone.length < 10 || phone.length > 15) {
          showToast("Enter a valid phone number with country code.");
          return;
        }

        busy = true;
        pairBtn.disabled = true;
        pairBtn.textContent = "Generating...";

        if (codeDisplay) {
          codeDisplay.textContent = "PLEASE WAIT...";
        }

        try {
          const result = await apiRequest("/api/whatsapp/pair", {
            method: "POST",
            body: JSON.stringify({ phoneNumber: phone })
          });

          if (result.pairingCode) {
            showPairingCode(result.pairingCode);
            showToast("Pairing code generated successfully.", true);
          } else if (result.connected) {
            showPairingCode("BOT ACTIVE");
            setConnection("Connected");
            showToast("WhatsApp is already connected.", true);
          } else {
            throw new Error(result.error || "No pairing code returned.");
          }

        } catch (error) {
          console.error("Pairing request failed:", error);

          if (codeDisplay) {
            codeDisplay.textContent = "PAIRING FAILED";
          }

          showToast(error.message);

        } finally {
          busy = false;
          pairBtn.disabled = false;
          pairBtn.textContent = "Generate Pairing Code";
        }
      });
    }

    if (codeDisplay) {
      codeDisplay.addEventListener("click", async () => {
        const value = codeDisplay.textContent.trim();

        if (!value || [
          "XXXX-XXXX",
          "PLEASE WAIT...",
          "PAIRING FAILED",
          "BOT ACTIVE"
        ].includes(value)) return;

        try {
          await navigator.clipboard.writeText(value);
          showToast("Pairing code copied.", true);
        } catch {
          showToast("Copy failed. Copy the code manually.");
        }
      });
    }

    showToast("Classic Nehy Bot dashboard initialized.", true);

  } catch (error) {
    console.error("Application initialization:", error);
    setConnection("Initialization Error");
    showToast(error.message);
  }
})();
