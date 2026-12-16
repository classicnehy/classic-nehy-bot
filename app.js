(async function () {
  const toast = document.createElement("div");
  toast.style.cssText =
    "position:fixed;bottom:18px;right:18px;padding:12px 18px;background:rgba(17,25,44,0.92);backdrop-filter:blur(10px);color:#f8fafc;border:1px solid rgba(56,189,248,0.3);border-radius:12px;font-size:13px;z-index:9999;font-family:'Inter',sans-serif;box-shadow:0 10px 30px rgba(0,0,0,0.4)";
  toast.textContent = "Connecting to Supabase & Bot Backend...";
  document.body.appendChild(toast);

  const badge = document.getElementById("connectionBadge");
  const connText = document.getElementById("connectionText");
  const pairBtn = document.getElementById("wa-pair-btn");
  const phoneInput = document.getElementById("wa-phone");
  const codeDisplay = document.getElementById("wa-code-display");

  try {
    if (!window.SUPABASE_URL || !window.SUPABASE_ANON_KEY) {
      throw new Error("Supabase configuration is missing.");
    }

    const client = window.supabase.createClient(
      window.SUPABASE_URL,
      window.SUPABASE_ANON_KEY
    );

    const { data, error } = await client.auth.getSession();
if (error) throw error;

window.supabaseClient = client;

const authLink = document.querySelector(
  'nav a[href="auth.html"]'
);

if (authLink && data.session) {
  authLink.textContent = "Dashboard";
  authLink.href = "dashboard.html";
} else if (authLink) {
  authLink.textContent = "Sign In / Register";
  authLink.href = "auth.html";
}

    // Check Render backend & WhatsApp status
    const backendUrl = window.BACKEND_URL;
    const healthRes = await fetch(`${backendUrl}/health`);
    const healthData = await healthRes.json();

    if (healthData.whatsapp === "Connected") {
      if (badge) badge.classList.add("connected");
      if (connText) connText.textContent = "Connected";
      if (codeDisplay) {
        codeDisplay.textContent = "BOT ACTIVE";
        codeDisplay.style.color = "#10b981";
        codeDisplay.style.borderColor = "rgba(16, 185, 129, 0.4)";
      }
      if (pairBtn) {
        pairBtn.disabled = true;
        pairBtn.textContent = "Device Already Linked";
      }
    } else {
      if (connText) connText.textContent = "Not Connected";
    }

    // Pairing button click handler
    if (pairBtn) {
      pairBtn.addEventListener("click", async () => {
        const phone = phoneInput.value.trim().replace(/\D/g, "");
        if (!phone) {
          codeDisplay.textContent = "ENTER NUMBER";
          return;
        }
        pairBtn.disabled = true;
        pairBtn.textContent = "Generating...";
        codeDisplay.textContent = "WAIT...";

        try {
          const res = await fetch(`${backendUrl}/pair`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ phoneNumber: phone })
          });
          const data = await res.json();
          if (data.pairingCode) {
            codeDisplay.textContent = data.pairingCode;
          } else {
            codeDisplay.textContent = data.error || "FAILED";
          }
        } catch (err) {
          codeDisplay.textContent = "NETWORK ERROR";
        } finally {
          pairBtn.disabled = false;
          pairBtn.textContent = "Generate Pairing Code";
        }
      });
    }

    // Click code box to copy pairing code
    if (codeDisplay) {
      codeDisplay.addEventListener("click", () => {
        const text = codeDisplay.textContent.trim();
        if (text && text !== "XXXX-XXXX" && text !== "WAIT...") {
          navigator.clipboard.writeText(text);
          toast.textContent = "Copied: " + text;
          document.body.appendChild(toast);
          setTimeout(() => toast.remove(), 2500);
        }
      });
    }

    toast.textContent = "System Online";
    toast.style.borderColor = "#10b981";
    setTimeout(() => toast.remove(), 3000);
  } catch (error) {
    if (connText) connText.textContent = "Offline";
    toast.textContent = "Connection failed: " + error.message;
    toast.style.borderColor = "#ef4444";
  }
})();
