
(async function () {
  const status = document.createElement("div");

  status.style.cssText =
    "position:fixed;bottom:15px;left:15px;right:15px;padding:14px;background:#111a2b;color:white;border:1px solid #25334b;border-radius:10px;text-align:center;z-index:9999;font-family:Arial";

  status.textContent = "Connecting to Supabase...";
  document.body.appendChild(status);

  try {
    if (!window.SUPABASE_URL || !window.SUPABASE_ANON_KEY) {
      throw new Error("Supabase configuration is missing.");
    }

    if (!window.supabase) {
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src =
          "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2";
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
    status.textContent = "Supabase connected successfully!";
    status.style.borderColor = "#16a34a";

  } catch (error) {
    status.textContent = "Connection failed: " + error.message;
    status.style.borderColor = "#dc2626";
  }
})();
