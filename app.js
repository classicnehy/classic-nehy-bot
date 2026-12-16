
(async function () {
  "use strict";

  const toast = document.createElement("div");

  toast.style.cssText = `
    position:fixed;
    bottom:18px;
    right:18px;
    padding:12px 18px;
    background:rgba(17,25,44,0.96);
    backdrop-filter:blur(10px);
    color:#f8fafc;
    border:1px solid rgba(56,189,248,0.3);
    border-radius:12px;
    font-size:13px;
    z-index:99999;
    font-family:Inter,sans-serif;
    box-shadow:0 10px 30px rgba(0,0,0,0.4);
    max-width:90%;
  `;

  toast.textContent = "Connecting to Classic Nehy Bot...";
  document.body.appendChild(toast);

  const badge = document.getElementById("connectionBadge");
  const connText = document.getElementById("connectionText");
  const pairBtn = document.getElementById("wa-pair-btn");
  const phoneInput = document.getElementById("wa-phone");
  const codeDisplay = document.getElementById("wa-code-display");

  let client = null;
  let backendUrl = "";

  function showToast(message, success = false) {
    toast.textContent = message;
    toast.style.borderColor = success ? "#10b981" : "#ef4444";

    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => toast.remove(), 4000);
  }

  function setConnection(status) {
    if (connText) connText.textContent = status;

    if (badge) {
      badge.classList.toggle("connected", status === "Connected");
    }
  }

  async function apiRequest(path, options = {}) {
    if (!backendUrl) {
      throw new Error("Backend URL is missing.");
    }

    const sessionResult = await client.auth.getSession();

    if (sessionResult.error) {
      throw sessionResult.error;
    }

    const session = sessionResult.data.session;

    if (!session?.access_token) {
      throw new Error("Please sign in before connecting WhatsApp.");
    }

    const headers = {
      Accept: "application/json",
      Authorization: `Bearer ${session.access_token}`,
      ...(options.headers || {})
    };

    const response = await fetch(
      `${backendUrl}${path}`,
      {
        ...options,
        headers
      }
    );

    const responseText = await response.text();

    let result;

    try {
      result = JSON.parse(responseText);
    } catch {
      console.error("Backend returned non-JSON:", {
        status: response.status,
        response: responseText.slice(0, 500)
      });

      throw new Error(
        response.status === 404
          ? "API route not found. Check server.js."
          : `Server returned HTML instead of JSON (HTTP ${response.status}).`
      );
    }

    if (!response.ok) {
      throw new Error(
        result.error || result.message || `HTTP ${response.status}`
      );
    }

    return result;
  }

  function showPairingCode(code) {
    if (!codeDisplay) return;

    codeDisplay.textContent = code;
    codeDisplay.style.color = "#10b981";
    codeDisplay.style.borderColor = "rgba(16,185,129,0.5)";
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

        if (codeDisplay) {
          codeDisplay.textContent = "BOT ACTIVE";
          codeDisplay.style.color = "#10b981";
        }

        if (pairBtn) {
          pairBtn.disabled = true;
          pairBtn.textContent = "Device Already Linked";
        }
      } else {
        setConnection("Not Connected");
      }
    } catch (error) {
      console.error("WhatsApp status:", error);
      setConnection("Not Connected");
    }
  }

  try {
    // Validate Supabase configuration
    if (
      !window.SUPABASE_URL ||
      !window.SUPABASE_ANON_KEY
    ) {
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

    // Check logged-in customer
    const { data, error } = await client.auth.getSession();

    if (error) throw error;

    const authLink = document.querySelector(
      'nav a[href="auth.html"]'
    );

    if (authLink) {
      if (data.session) {
        authLink.textContent = "Dashboard";
        authLink.href = "dashboard.html";
      } else {
        authLink.textContent = "Sign In / Register";
        authLink.href = "auth.html";
      }
    }

    // Require login before pairing
    if (!data.session) {
      setConnection("Sign In Required");

      if (pairBtn) {
        pairBtn.disabled = true;
        pairBtn.textContent = "Sign In to Connect";
        pairBtn.addEventListener("click", () => {
          window.location.href = "auth.html";
        });
      }

      showToast("Please sign in to connect your WhatsApp account.");
      return;
    }

    // Check individual customer's WhatsApp status
    await checkWhatsAppStatus();

    // Pairing button
    if (pairBtn) {
      pairBtn.addEventListener("click", async () => {
        const phone = (phoneInput?.value || "")
          .trim()
          .replace(/\D/g, "");

        if (!phone || phone.length < 10 || phone.length > 15) {
          if (codeDisplay) {
            codeDisplay.textContent = "CHECK PHONE NUMBER";
          }

          showToast("Enter a valid phone number with country code.");
          return;
        }

        pairBtn.disabled = true;
        pairBtn.textContent = "Generating...";
        
        if (codeDisplay) {
          codeDisplay.textContent = "PLEASE WAIT...";
        }

        try {
          const result = await apiRequest(
            "/api/whatsapp/pair",
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json"
              },
              body: JSON.stringify({
                phoneNumber: phone
              })
            }
          );

          if (result.pairingCode) {
            showPairingCode(result.pairingCode);
            showToast("Pairing code generated successfully.", true);
          } else if (result.connected) {
            showPairingCode("BOT ACTIVE");
            showToast("WhatsApp is already connected.", true);
          } else {
            throw new Error(
              result.error || "Pairing code was not returned."
            );
          }
        } catch (error) {
          console.error("Pairing error:", error);

          if (codeDisplay) {
            codeDisplay.textContent = "PAIRING FAILED";
          }

          showToast(error.message);
        } finally {
          pairBtn.disabled = false;
          pairBtn.textContent = "Generate Pairing Code";
        }
      });
    }

    // Copy pairing code
    if (codeDisplay) {
      codeDisplay.addEventListener("click", async () => {
        const value = codeDisplay.textContent.trim();

        if (
          !value ||
          value === "XXXX-XXXX" ||
          value === "PLEASE WAIT..." ||
          value === "PAIRING FAILED" ||
          value === "BOT ACTIVE"
        ) {
          return;
        }

        try {
          await navigator.clipboard.writeText(value);
          showToast("Pairing code copied.", true);
        } catch {
          showToast("Unable to copy. Please copy the code manually.");
        }
      });
    }

    showToast("Classic Nehy Bot is online.", true);

  } catch (error) {
    console.error("Application initialization:", error);

    setConnection("Offline");
    showToast("Connection failed: " + error.message);
  }
})();
