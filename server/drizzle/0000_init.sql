CREATE TABLE "auth_nonces" (
	"nonce" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "hsp_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"knock_id" text,
	"tool" text NOT NULL,
	"request" jsonb,
	"response" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inboxes" (
	"owner" text PRIMARY KEY NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"delegate_address" text,
	"delegate_on" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knocks" (
	"id" text PRIMARY KEY NOT NULL,
	"owner" text NOT NULL,
	"payer" text NOT NULL,
	"token" text NOT NULL,
	"message" text NOT NULL,
	"message_hash" text NOT NULL,
	"amount" text NOT NULL,
	"reply_window" text NOT NULL,
	"nonce" text NOT NULL,
	"deposit_address" text NOT NULL,
	"state" text NOT NULL,
	"ip" text NOT NULL,
	"knock_token_hash" text NOT NULL,
	"flow_id" text,
	"payment_request_id" text,
	"hsp_status" text,
	"status_reason" text,
	"payment_tx" text,
	"attribution_verified" boolean,
	"quote_expires_at" timestamp with time zone,
	"cart_expiry" timestamp with time zone NOT NULL,
	"eip712" jsonb,
	"token_total_raw" text,
	"prepared" text,
	"payment_mandate_json" text,
	"reply_by" text,
	"delivered_at" timestamp with time zone,
	"reply_text" text,
	"reply_hash" text,
	"replied_by" text,
	"agent_summary" text,
	"agent_suggestion" text,
	"agent_draft" text,
	"reply_candidates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "relays" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner" text NOT NULL,
	"kind" text NOT NULL,
	"tx_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"owner" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "knocks_owner_idx" ON "knocks" USING btree ("owner");--> statement-breakpoint
CREATE INDEX "knocks_state_idx" ON "knocks" USING btree ("state");--> statement-breakpoint
CREATE INDEX "knocks_ip_created_idx" ON "knocks" USING btree ("ip","created_at");--> statement-breakpoint
CREATE INDEX "knocks_payer_idx" ON "knocks" USING btree ("payer");--> statement-breakpoint
CREATE INDEX "relays_owner_created_idx" ON "relays" USING btree ("owner","created_at");