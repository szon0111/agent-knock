ALTER TABLE "auth_nonces" ADD COLUMN "ip" text;--> statement-breakpoint
CREATE INDEX "auth_nonces_ip_created_idx" ON "auth_nonces" USING btree ("ip","created_at");