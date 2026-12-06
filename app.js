(async function () {
  const status = document.createElement("div");
  status.style.cssText =
    "position:fixed;bottom:15px;left:15px;right:15px;padding:14px;background:#111a2b;color:white;border:1px solid #25334b;border-radius:10px;text-align:center;z-index:9999;font-family:Arial";
  status.textContent = "Connecting to Supabase & Bot Backend...";
  document.body.appendChild(status);

  try {
    if (!window.SUPABASE_URL || !window.SUPABASE_ANON_KEY) {
      throw new Error("Supabase configuration is missing.");
    }

    if (!window.supabase) {
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2";
        script.onload = resolve;
        script.onerror = reject;
        document.head.appendChild(script);
      });
    }

    const client = window.supabase.createClient(
      window.SUPABASE_URL,
      window.SUPABASE_ANON_KEY
    );

    const { error } = await client.auth.getSession();
    if (error) throw error;
    window.supabaseClient = client;

    // Check Render backend & WhatsApp status
    const backendUrl = window.BACKEND_URL;
    const healthRes = await fetch(`${backendUrl}/health`);
    const healthData = await healthRes.json();

    const connEl = document.querySelector(".status .offline");
    if (connEl && healthData.whatsapp === "Connected") {
      connEl.textContent = "Connected";
      connEl.style.color = "#22c55e";
    }

    // Add WhatsApp Pairing UI inside the Bot Overview card
    const statusCard = document.querySelector(".status");
    if (statusCard && healthData.whatsapp !== "Connected") {
      const pairBox = document.createElement("div");
      pairBox.style.cssText =
        "margin-top:20px;padding-top:20px;border-top:1px solid #25334b;text-align:center";
      pairBox.innerHTML = `
        <p style="color:#aeb9ce;font-size:14px;margin-bottom:12px">
          Enter your WhatsApp number with country code (e.g., 255712345678)
        </p>
        <input id="wa-phone" type="tel" placeholder="2557XXXXXXXX"
          style="width:100%;max-width:260px;padding:11px;border-radius:8px;border:1px solid #25334b;background:#090d18;color:#fff;margin-bottom:10px;text-align:center" />
        <br/>
        <button id="wa-pair-btn"
          style="background:#168fe0;color:#fff;border:none;padding:12px 22px;border-radius:8px;font-weight:bold;cursor:pointer">
          Get Pairing Code
        </button>
        <div id="wa-code-display" style="margin-top:14px;font-size:20px;font-weight:bold;color:#36b8ff;letter-spacing:3px"></div>
      `;
      statusCard.appendChild(pairBox);

      document.getElementById("wa-pair-btn").addEventListener("click", async () => {
        const phone = document.getElementById("wa-phone").value.trim();
        const display = document.getElementById("wa-code-display");
        if (!phone) {
          display.textContent = "Enter a valid number first";
          return;
        }
        display.textContent = "Generating code...";
        try {
          const res = await fetch(`${backendUrl}/pair`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ phoneNumber: phone })
          });
          const data = await res.json();
          if (data.pairingCode) {
            display.textContent = data.pairingCode;
          } else {
            display.textContent = data.error || "Failed to get code";
          }
        } catch (err) {
          display.textContent = "Error: " + err.message;
        }
      });
    }

    status.textContent = "Supabase & Bot Backend connected!";
    status.style.borderColor = "#16a34a";
    setTimeout(() => status.remove(), 4000);
  } catch (error) {
    status.textContent = "Connection failed: " + error.message;
    status.style.borderColor = "#dc2626";
  }
})();
