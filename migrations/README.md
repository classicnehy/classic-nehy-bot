# Database setup for the new dashboard features

Before deploying the expanded dashboard, run these SQL migration files in the Supabase SQL Editor, in this order:

1. `migrations/20261223_bot_automation_rules.sql`
2. `migrations/20261223_bot_activity_logs.sql`
3. `migrations/20261223_assistant_experience.sql`
4. `migrations/20261223_scheduled_messages.sql`
5. `migrations/20261223_quick_replies.sql`
6. `migrations/20261223_contact_manager.sql`

The automation enable/pause controls use the existing `bot_automation_rules.enabled` column and require no additional migration.

Run each file once. The backend uses the existing Supabase service-role key and verifies the signed-in user's token before accessing account data. The new tables have Row Level Security enabled and are accessed through the authenticated backend.

## AI auto-replies

Keyword automations work without an AI provider key. To enable AI-generated replies:

1. Add `GEMINI_API_KEY` as a secret environment variable in Render.
2. Redeploy the service.
3. In the dashboard, enable **AI chatbot** under Bot Settings.

AI auto-replies only respond in one-to-one chats, are opt-in, and use a per-contact cooldown. Keyword replies also only respond in one-to-one chats. Group chats are not automatically answered.

## Deployment

Deploy the latest `main` branch to Render after applying the migrations. Verify the health endpoint and test with a separate WhatsApp account before relying on the automation.
